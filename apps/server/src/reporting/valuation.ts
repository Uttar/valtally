// Tableless Reporting composes owner reads and public reference valuation.
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import type { SpacesService } from '../access/spaces.js';
import type { AssetIdentity } from '../assets/service.js';
import { createHash } from 'node:crypto';
import { ConfigurationFailure } from '../commands/configuration.js';
import { listAssets } from '../assets/presentation.js';
import { currentMarketSnapshot } from '../assets/market-repository.js';
import { marketQuote } from '../assets/market-model.js';
import type { MarketRate } from '../assets/valuation.js';
import { readRateConfigurations, rateConfiguration, manualQuote } from '../assets/rates.js';

export async function readValuation(
  trx: Transaction<DatabaseSchema>,
  spaces: Pick<SpacesService, 'isMember' | 'readInContext'>,
  actorId: string,
  spaceId: string,
) {
  if (!(await spaces.isMember(trx, actorId, spaceId))) return undefined;
  const space = await spaces.readInContext(trx, spaceId);
  if (!space) return undefined;
  const assets: AssetIdentity[] = [];
  let cursor: string | undefined;
  do {
    const page = await listAssets(trx, spaceId, { limit: 50, cursor });
    assets.push(...page.assets.filter((asset): asset is AssetIdentity => asset !== undefined));
    cursor = page.next_cursor ?? undefined;
  } while (cursor);
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: space.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const part = (type: string) => parts.find((item) => item.type === type)!.value;
  const date = `${part('year')}-${part('month')}-${part('day')}`;
  const configurations = new Map(
    (await readRateConfigurations(trx, spaceId)).map((row) => [row.id, row]),
  );
  const marketRates = await currentMarketSnapshot(trx, assets, now);
  return { assets, target: space.baseAsset, configurations, date, now, marketRates };
}

/** Resolve saved public observations and tenant settings without provider network work. */
export function resolveValuation(
  input: Awaited<ReturnType<typeof readValuation>>,
  originalOnly = false,
) {
  return Promise.resolve().then(() => {
    if (!input) return undefined;
    const { assets, target, configurations, date, now, marketRates } = input;
    return {
      asset: target,
      date,
      rates: assets.map(
        (
          asset,
        ): {
          asset: AssetIdentity;
          configuration: ReturnType<typeof rateConfiguration>;
          pricing_code: string;
          quote: Omit<MarketRate, 'code'> | null;
        } => ({
          asset,
          configuration: rateConfiguration(configurations.get(asset.id)!),
          pricing_code: asset.code,
          quote:
            asset.id !== target.id && configurations.get(asset.id)!.rate_source === 'manual'
              ? manualQuote(configurations.get(asset.id)!, asset, target, now)
              : asset.id === target.id ||
                  (asset.kind === 'fiat' && target.kind === 'fiat' && asset.code === target.code)
                ? { rate: '1', date, source: 'Identity', inverse: false }
                : originalOnly
                  ? null
                  : marketQuote(asset, target, marketRates, now, 'current'),
        }),
      ),
    };
  });
}

/** Bind report views to one ledger generation, target unit and exact quote set. */
export function reportValuationSnapshot(
  ledgerVersion: string,
  target: AssetIdentity,
  valuation: NonNullable<Awaited<ReturnType<typeof resolveValuation>>>,
) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        ledgerVersion,
        target.id,
        target.decimalPlaces,
        valuation.rates
          .map((row) => [row.asset.id, row.asset.decimalPlaces, row.quote] as const)
          .sort((a, b) => a[0].localeCompare(b[0])),
      ]),
    )
    .digest('hex');
}

export function requireReportValuationSnapshot(
  expected: string | undefined,
  ledgerVersion: string,
  target: AssetIdentity,
  valuation: NonNullable<Awaited<ReturnType<typeof resolveValuation>>>,
) {
  if (
    expected !== undefined &&
    expected !== reportValuationSnapshot(ledgerVersion, target, valuation)
  )
    throw new ConfigurationFailure('precondition_failed');
}
