import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { Link } from 'react-router';
import {
  getValuation,
  setAssetRate,
  type AccountAsset,
  type GetValuation200RatesItem,
  type SetAssetRateBody,
  type Space,
} from '../api/generated/valtally.js';
import { refreshSpaceQueries, spaceQueryKey } from '../api/space-cache.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import {
  formatExactDecimal,
  formatExactRate,
  MoneyField,
  parseExactMoneyInput,
} from '../i18n/money.js';
import styles from '../styles/form.module.css';
import layout from './exchange-rates.module.css';
import { FormAlert } from './credential-form.js';
import { PrimaryCurrencySettings } from './primary-currency.js';
import { SignedInPanel } from './signed-in.js';
import { PageHeading } from './page-heading.js';
import { WorkspaceNavigation } from './workspace-navigation.js';

export const rateMessages = defineMessages({
  title: {
    defaultMessage: 'Exchange rates',
    description: 'Exchange rate settings page and navigation link.',
  },
  settings: {
    defaultMessage: 'Back to settings',
    description: 'Return from exchange rates to general settings.',
  },
  loading: {
    defaultMessage: 'Loading exchange rates…',
    description: 'Current rate loading status.',
  },
  reload: {
    defaultMessage: 'Reload rates',
    description: 'Reload saved configuration and cached reference quotes.',
  },
  source: {
    defaultMessage: 'Rate source',
    description: 'Per-currency valuation source selection.',
  },
  currency: {
    defaultMessage: 'Currency',
    description: 'Currency column in the exchange rates table.',
  },
  exchangeRate: {
    defaultMessage: 'Exchange rate',
    description: 'Exact quote column in the exchange rates table.',
  },
  provenance: {
    defaultMessage: 'Source / date',
    description: 'Quote provider and observation date column in the exchange rates table.',
  },
  automatic: {
    defaultMessage: 'System rate',
    description: 'Use the shared daily system exchange rate.',
  },
  manual: { defaultMessage: 'Custom rate', description: 'Use an exact rate entered by the user.' },
  identity: { defaultMessage: 'Same currency', description: 'Identity exchange rate provenance.' },
  rate: {
    defaultMessage: '1 {base} equals this amount in {quote}',
    description: 'Exact manual rate input with explicit pair direction.',
  },
  pair: {
    defaultMessage: '1 {base} = {rate} {quote}',
    description: 'Reference quote retaining its exact original orientation.',
  },
  observed: {
    defaultMessage: '{source} · {date}',
    description: 'Rate source and observation date.',
  },
  missing: {
    defaultMessage: 'The system rate is not available yet. You can enter a custom rate.',
    description: 'Explicit missing valuation and recovery guidance.',
  },
  save: {
    defaultMessage: 'Save rate settings',
    description: 'Save system or custom reference rate choice.',
  },
  saved: {
    defaultMessage: 'Rate settings saved.',
    description: 'Rate configuration save confirmation.',
  },
});

const label = (asset: AccountAsset) => asset.display_name ?? asset.short_designation ?? asset.code;

export function ExchangeRatesRoute({ space }: { readonly space: Space }) {
  const intl = useIntl();
  const client = useQueryClient();
  const [notice, setNotice] = useState<'saved'>();
  const rates = useQuery({
    queryKey: spaceQueryKey(space.id, 'exchange-rates'),
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const result = await getValuation(space.id, { signal });
      if (result.status !== 200) throw new Error('rates unavailable');
      return result.data;
    },
    retry: false,
  });
  async function refresh() {
    await refreshSpaceQueries(client, space.id);
  }
  return (
    <SignedInPanel
      heading="Valtally"
      wide
      destination="overview"
      navigation={<WorkspaceNavigation active="settings" />}
    >
      <div className={`${styles['settingsPage']} ${layout['page']}`}>
        <PageHeading
          title={intl.formatMessage(rateMessages.title)}
          actions={<Link to="/settings">{intl.formatMessage(rateMessages.settings)}</Link>}
        />
        <div className={layout['toolbar']}>
          <PrimaryCurrencySettings space={space} className={layout['primaryCurrency']} />
          <button
            type="button"
            disabled={rates.isFetching}
            onClick={() => {
              setNotice(undefined);
              void rates.refetch();
            }}
          >
            {intl.formatMessage(rateMessages.reload)}
          </button>
        </div>
        {notice ? <p role="status">{intl.formatMessage(rateMessages[notice])}</p> : null}
        {rates.isPending ? <p role="status">{intl.formatMessage(rateMessages.loading)}</p> : null}
        {rates.error ? <FormAlert message={problemMessage(problemCodeOf(rates.error))} /> : null}
        <div
          className={layout['viewport']}
          tabIndex={0}
          role="region"
          aria-label={intl.formatMessage(rateMessages.title)}
        >
          <table className={layout['table']} aria-label={intl.formatMessage(rateMessages.title)}>
            <thead>
              <tr>
                <th scope="col">{intl.formatMessage(rateMessages.currency)}</th>
                <th scope="col">{intl.formatMessage(rateMessages.exchangeRate)}</th>
                <th scope="col">{intl.formatMessage(rateMessages.provenance)}</th>
                <th scope="col">{intl.formatMessage(rateMessages.source)}</th>
              </tr>
            </thead>
            <tbody>
              {rates.data?.rates.map((row) => (
                <RateRow
                  key={`${row.asset.id}:${rates.data.asset.id}:${row.configuration.version}:${row.pricing_code}`}
                  spaceId={space.id}
                  row={row}
                  target={rates.data.asset}
                  onSaved={async (notice) => {
                    await refresh();
                    setNotice(notice);
                  }}
                />
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </SignedInPanel>
  );
}

export function RateRow({
  spaceId,
  row,
  target,
  onSaved,
}: {
  readonly spaceId: string;
  readonly row: GetValuation200RatesItem;
  readonly target: AccountAsset;
  readonly onSaved: (notice: 'saved') => Promise<void>;
}) {
  const intl = useIntl();
  const id = useId();
  const [source, setSource] = useState<'automatic' | 'manual'>(
    row.configuration.source === 'manual' ? 'manual' : 'automatic',
  );
  const [rateDraft, setRateDraft] = useState({
    locale: intl.locale,
    value:
      row.configuration.quote_asset_id === target.id && row.configuration.rate
        ? formatExactDecimal(row.configuration.rate, intl.locale)
        : '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const lock = useRef(false);
  const retry = useRef<{ digest: string; key: string } | undefined>(undefined);
  const canonical = parseExactMoneyInput(rateDraft.value, rateDraft.locale, 30);
  const rate =
    rateDraft.locale !== intl.locale && canonical !== undefined
      ? formatExactDecimal(canonical, intl.locale)
      : rateDraft.value;
  const valid =
    source !== 'manual' ||
    (canonical !== undefined &&
      /^(?:0|[1-9][0-9]{0,47})(?:\.[0-9]{1,30})?$/.test(canonical) &&
      /[1-9]/.test(canonical));
  async function save() {
    if (lock.current || !valid) return;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    const body: SetAssetRateBody = {
      source,
      rate: source === 'manual' ? canonical! : null,
      quote_asset_id: target.id,
      expected_version: row.configuration.version,
    };
    const digest = JSON.stringify(body);
    if (retry.current?.digest !== digest) retry.current = { digest, key: crypto.randomUUID() };
    try {
      const result = await setAssetRate(spaceId, row.asset.id, body, {
        'idempotency-key': retry.current.key,
      });
      if (result.status !== 200) throw new Error('rate save unavailable');
      await onSaved('saved');
    } catch (failure) {
      setError(failure);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const quote = row.quote;

  return (
    <tr aria-labelledby={id}>
      <th scope="row" id={id}>
        <bdi>{label(row.asset)}</bdi>
      </th>
      <td className={layout['quote']}>
        {quote ? (
          intl.formatMessage(rateMessages.pair, {
            base: quote.inverse ? label(target) : label(row.asset),
            rate: formatExactRate(quote.rate, intl.locale),
            quote: quote.inverse ? label(row.asset) : label(target),
          })
        ) : (
          <p role="status">{intl.formatMessage(rateMessages.missing)}</p>
        )}
      </td>
      <td className={layout['provenance']}>
        {quote
          ? intl.formatMessage(rateMessages.observed, {
              source:
                quote.source === 'Manual'
                  ? intl.formatMessage(rateMessages.manual)
                  : quote.source === 'Identity'
                    ? intl.formatMessage(rateMessages.identity)
                    : quote.source,
              date: intl.formatDate(`${quote.date}T12:00:00Z`, { timeZone: 'UTC' }),
            })
          : null}
      </td>
      <td>
        {row.asset.id !== target.id ? (
          <form
            className={layout['rateForm']}
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <label className={styles['field']}>
              <span className={layout['visuallyHidden']}>
                {intl.formatMessage(rateMessages.source)}
              </span>
              <select
                className={styles['input']}
                value={source}
                disabled={busy}
                onChange={(event) => setSource(event.target.value as typeof source)}
              >
                <option value="automatic">{intl.formatMessage(rateMessages.automatic)}</option>
                <option value="manual">{intl.formatMessage(rateMessages.manual)}</option>
              </select>
            </label>
            {source === 'manual' ? (
              <MoneyField
                name="rate"
                label={intl.formatMessage(rateMessages.rate, {
                  base: label(row.asset),
                  quote: label(target),
                })}
                value={rate}
                onChange={(value) => setRateDraft({ value, locale: intl.locale })}
                decimalPlaces={30}
                disabled={busy}
              />
            ) : null}
            <button className={styles['submit']} type="submit" disabled={busy || !valid}>
              {intl.formatMessage(rateMessages.save)}
            </button>
            {error ? <FormAlert message={problemMessage(problemCodeOf(error))} /> : null}
          </form>
        ) : null}
      </td>
    </tr>
  );
}
