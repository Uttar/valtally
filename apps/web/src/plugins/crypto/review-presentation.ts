import type { ReadCryptoReview200 } from '../../api/generated/valtally.js';
import type { ReviewStatus } from '../integrations/review.js';
import { parseExactMoneyInput } from '../../i18n/money.js';

export function cryptoReviewSettingsHref(
  connectionId: string,
  focus: 'mapping' | 'history' = 'mapping',
  assetId?: string,
) {
  return (
    '/settings/integrations?section=crypto&connection=' +
    encodeURIComponent(connectionId) +
    (assetId ? '&asset=' + encodeURIComponent(assetId) : '') +
    (focus === 'history' ? '&focus=history#crypto-history-' : '#crypto-source-') +
    encodeURIComponent(connectionId)
  );
}

/** Display advice only. The server remains the authority for import eligibility. */
export function cryptoReviewAccountIssues(
  row: ReadCryptoReview200['items'][number],
  accounts: readonly { id: string; asset_policy: { asset: { decimal_places: number } } }[],
  assets: readonly { id: string; account_id: string | null }[],
) {
  const missing = new Set<string>(),
    unusable = new Set<string>();
  function inspect(assetId: string, accountId: string | null, amount?: string) {
    if (!accountId) {
      missing.add(assetId);
      return;
    }
    const account = accounts.find((item) => item.id === accountId);
    if (
      !account ||
      (amount !== undefined &&
        parseExactMoneyInput(amount, 'en', account.asset_policy.asset.decimal_places) !== amount)
    )
      unusable.add(assetId);
  }
  if (!row.components.length) {
    for (const amount of row.source_amounts ?? []) {
      if (amount.kind === 'fee' && /^0(?:\.0+)?$/.test(amount.amount)) continue;
      inspect(
        amount.asset_id,
        assets.find((asset) => asset.id === amount.asset_id)?.account_id ?? null,
      );
    }
  }
  for (const component of row.components) {
    if (component.mapped) continue;
    inspect(component.asset_id, component.account_id, component.amount);
    if (component.destination_asset_id)
      inspect(
        component.destination_asset_id,
        component.destination_account_id,
        component.destination_amount,
      );
  }
  return { missing: [...missing], unusable: [...unusable] };
}

export function cryptoReviewStatus(row: ReadCryptoReview200['items'][number]): ReviewStatus {
  if (row.state === 'skipped') return 'excluded';
  if (row.state === 'changed') return 'attention';
  if (row.state !== 'unreviewed') return 'processed';
  if (row.reason || !row.components.length) return 'attention';
  if (
    row.components.some(
      (c) => !c.account_id || (c.destination_asset_id && !c.destination_account_id),
    )
  )
    return 'mapping';
  if (row.components.some((c) => !c.mapped)) return 'attention';
  return 'ready';
}

/** A readable label is presentation only; mapping always uses the exact asset ID. */
export function sourceAssetLabel(
  id: string,
  assets: readonly { id: string; symbol: string | null }[],
) {
  const symbol = assets.find((asset) => asset.id === id)?.symbol;
  if (symbol) return symbol;
  if (/^exchange:[^/]+\/asset:/.test(id)) {
    try {
      return decodeURIComponent(id.slice(id.indexOf('/asset:') + 7));
    } catch {
      return id;
    }
  }
  return id;
}
