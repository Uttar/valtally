import { spaceAssets } from '../api/space-assets.js';
import { DateInput } from './date-input.js';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { defineMessages, useIntl, type MessageDescriptor } from 'react-intl';
import {
  calculateHistoricalValuation,
  createPriceObservation,
  getHistoricalRatePolicy,
  listPriceObservations,
  setHistoricalRatePolicy,
  type AccountAsset,
  type CalculateHistoricalValuation200,
  type CreatePriceObservationBody,
  type SetHistoricalRatePolicyBody,
  type Space,
} from '../api/generated/valtally.js';
import { ApiProblem } from '../api/http.js';
import { spaceQueryKey } from '../api/space-cache.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { formatExactDecimal, MoneyField, parseExactMoneyInput } from '../i18n/money.js';
import styles from '../styles/form.module.css';
import { FormAlert } from './credential-form.js';
import { SearchableSelect } from './searchable-select.js';
import { useOptionalFeature } from './feature-preferences.js';

const messages = defineMessages({
  title: {
    defaultMessage: 'Historical rates',
    description: 'Optional historical observation settings heading.',
  },
  intro: {
    defaultMessage:
      'Save dated prices and check a value on a chosen date. Current balances and reports keep their existing rates.',
    description: 'Explain the separate historical calculator.',
  },
  base: { defaultMessage: 'From currency', description: 'Historical base asset selection.' },
  quote: {
    defaultMessage: 'To currency',
    description: 'Historical quote and valuation target asset.',
  },
  rate: {
    defaultMessage: '1 {base} = this amount in {quote}',
    description: 'Exact historical observation orientation.',
  },
  observed: {
    defaultMessage: 'Observed at (UTC)',
    description: 'Observation datetime input uses UTC explicitly.',
  },
  source: {
    defaultMessage: 'Source code',
    description: 'Short machine source label for historical price.',
  },
  sourceHelp: {
    defaultMessage:
      'Use manual, or a short code with letters, digits, dots, underscores or hyphens.',
    description: 'Accepted historical source code grammar.',
  },
  priority: {
    defaultMessage: 'Source priority (0–1000; lower wins)',
    description: 'Historical observation priority direction.',
  },
  advanced: {
    defaultMessage: 'Source and freshness',
    description: 'Collapsed advanced historical rate settings.',
  },
  age: {
    defaultMessage: 'Maximum age in seconds (blank uses the default)',
    description: 'Optional stricter historical observation age.',
  },
  ageHelp: {
    defaultMessage:
      'Defaults: seven days for fiat, one day for crypto. You can shorten this limit. A pair uses the shorter limit of its two currencies.',
    description: 'Explain historical age defaults and pair behavior.',
  },
  savePolicy: {
    defaultMessage: 'Save freshness limit',
    description: 'Save asset historical staleness settings.',
  },
  save: {
    defaultMessage: 'Save rate',
    description: 'Append an immutable historical observation.',
  },
  retry: {
    defaultMessage: 'Retry the same save',
    description: 'Retry frozen historical mutation after uncertain transport.',
  },
  saved: {
    defaultMessage: 'Rate saved permanently. To record a different rate, add a new entry.',
    description: 'Historical observation save success.',
  },
  policySaved: {
    defaultMessage: 'Freshness limit saved.',
    description: 'Historical rate policy save success.',
  },
  refresh: {
    defaultMessage: 'Reload history',
    description: 'Read historical observation list again.',
  },
  next: {
    defaultMessage: 'Next rates',
    description: 'Load next ID-ordered observation page.',
  },
  first: {
    defaultMessage: 'First rates',
    description: 'Return to beginning of observation history.',
  },
  history: {
    defaultMessage: 'Saved rates for this currency pair',
    description: 'Historical observation list scope.',
  },
  row: {
    defaultMessage: '{date} · {rate} · {source} · priority {priority}',
    description: 'Historical price row with original rate and source.',
  },
  historyFailed: {
    defaultMessage: 'Could not load saved rates. Try reloading the history.',
    description: 'Historical-price list read failure, separate from form validation.',
  },
  noRows: {
    defaultMessage: 'No rates saved for this pair yet.',
    description: 'Historical price empty state.',
  },
  amount: {
    defaultMessage: 'Amount to value',
    description: 'Exact standalone historical calculator amount.',
  },
  date: { defaultMessage: 'Valuation date', description: 'Historical calculator calendar date.' },
  timezone: {
    defaultMessage: 'Valuation timezone',
    description: 'Explicit frozen timezone for historical date cutoff.',
  },
  calculate: {
    defaultMessage: 'Calculate date value',
    description: 'Read-only historical amount conversion action.',
  },
  result: {
    defaultMessage: 'Known value: {amount} {currency}',
    description: 'Exact known historical subtotal.',
  },
  incomplete: {
    defaultMessage: 'No suitable rate is available to value this amount.',
    description: 'No zero substitution for missing historical rates.',
  },
  stale: {
    defaultMessage: 'The last available rate is too old to value this amount.',
    description: 'Historical staleness presentation.',
  },
  provenance: {
    defaultMessage:
      '{orientation, select, inverse {Inverse rate from} other {Direct rate}} {rate} · {source} · {date}',
    description: 'Chosen historical observation provenance and original rate.',
  },
  validation: {
    defaultMessage: 'Check the currencies, exact amount, rate and date.',
    description: 'Local historical form validation error.',
  },
  choose: {
    defaultMessage: 'Choose a currency',
    description: 'Unselected historical asset field.',
  },
});
/** Preserve command identity unless the server confirms a terminal rejection. */
export function retryHistoricalWrite(error: unknown): boolean {
  return (
    !(error instanceof ApiProblem) ||
    error.status >= 500 ||
    error.status === 408 ||
    error.status === 429 ||
    error.code === 'idempotency_in_progress'
  );
}
export function HistoricalRatesSettings({ space }: { readonly space: Space }) {
  return useOptionalFeature('historical_rates') ? (
    <HistoricalRatesPanel key={space.id} space={space} />
  ) : null;
}
function HistoricalRatesPanel({ space }: { readonly space: Space }) {
  const intl = useIntl();
  const client = useQueryClient();
  const [base, setBase] = useState('');
  const [quote, setQuote] = useState(space.base_asset.id);
  const [rate, setRate] = useState('');
  const [observed, setObserved] = useState('');
  const [source, setSource] = useState('manual');
  const [priority, setPriority] = useState('100');
  const [age, setAge] = useState<string>();
  const [quantity, setQuantity] = useState('');
  const [date, setDate] = useState('');
  const [timezone, setTimezone] = useState(space.timezone);
  const [cursor, setCursor] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageDescriptor>();
  const [notice, setNotice] = useState<'saved' | 'policySaved'>();
  const [value, setValue] = useState<CalculateHistoricalValuation200>();
  const pending = useRef<{ id: string; key: string; body: CreatePriceObservationBody } | undefined>(
    undefined,
  );
  const policyPending = useRef<
    { asset: string; key: string; body: SetHistoricalRatePolicyBody } | undefined
  >(undefined);
  const [locked, setLocked] = useState(false);
  const assets = useQuery(spaceAssets(space.id));
  const policy = useQuery({
    queryKey: spaceQueryKey(space.id, 'historical-policy', base),
    enabled: !!base,
    queryFn: async ({ signal }) => {
      const result = await getHistoricalRatePolicy(space.id, base, { signal });
      if (result.status !== 200) throw new Error('policy unavailable');
      return result.data;
    },
  });
  const history = useQuery({
    queryKey: spaceQueryKey(space.id, 'historical-observations', base, quote, cursor),
    enabled: !!base && !!quote && base !== quote,
    queryFn: async ({ signal }) => {
      const result = await listPriceObservations(
        space.id,
        { base_asset_id: base, quote_asset_id: quote, ...(cursor ? { cursor } : {}), limit: 20 },
        { signal },
      );
      if (result.status !== 200) throw new Error('history unavailable');
      return result.data;
    },
  });
  const baseAsset = assets.data?.find((a) => a.id === base);
  const quoteAsset = assets.data?.find((a) => a.id === quote);
  const label = (asset: AccountAsset) => asset.display_name ?? asset.code;
  const choose = (kind: 'base' | 'quote', id: string) => {
    if (kind === 'base') {
      setBase(id);
      setAge(undefined);
    } else setQuote(id);
    setCursor(undefined);
    setValue(undefined);
    setNotice(undefined);
  };
  async function saveObservation() {
    setError(undefined);
    setNotice(undefined);
    if (!pending.current) {
      const canonical = parseExactMoneyInput(rate, intl.locale, 30);
      const at = new Date(`${observed}Z`);
      if (
        !canonical ||
        canonical === '0' ||
        canonical.startsWith('-') ||
        !base ||
        !quote ||
        base === quote ||
        !Number.isFinite(at.getTime())
      ) {
        setError(messages.validation);
        return;
      }
      pending.current = {
        id: crypto.randomUUID(),
        key: crypto.randomUUID(),
        body: {
          base_asset_id: base,
          quote_asset_id: quote,
          rate: canonical,
          observed_at: at.toISOString(),
          source,
          priority: Number(priority),
        },
      };
    }
    setBusy(true);
    setLocked(true);
    try {
      const command = pending.current;
      const result = await createPriceObservation(space.id, command.id, command.body, {
        'idempotency-key': command.key,
      });
      if (result.status !== 200) {
        if (result.status < 500) {
          pending.current = undefined;
          setLocked(false);
        }
        setError(problemMessage(result.data.code));
        return;
      }
      // A confirmed commit is final even if its subsequent list refresh fails.
      pending.current = undefined;
      setLocked(false);
      setRate('');
      setNotice('saved');
      setValue(undefined);
      setCursor(undefined);
      void client.invalidateQueries({
        queryKey: spaceQueryKey(space.id, 'historical-observations'),
      });
    } catch (e) {
      if (!retryHistoricalWrite(e)) {
        pending.current = undefined;
        setLocked(false);
      }
      setError(problemMessage(problemCodeOf(e)));
    } finally {
      setBusy(false);
    }
  }
  async function savePolicy() {
    setError(undefined);
    setNotice(undefined);
    if (!policyPending.current) {
      if (!policy.data) return;
      policyPending.current = {
        asset: base,
        key: crypto.randomUUID(),
        body: {
          expected_version: policy.data.version,
          max_age_seconds:
            (age ??
              (policy.data.max_age_seconds === null ? '' : String(policy.data.max_age_seconds))) ===
            ''
              ? null
              : Number(age ?? policy.data.max_age_seconds),
        },
      };
    }
    setBusy(true);
    setLocked(true);
    try {
      const command = policyPending.current;
      const result = await setHistoricalRatePolicy(space.id, command.asset, command.body, {
        'idempotency-key': command.key,
      });
      if (result.status !== 200) {
        if (result.status < 500) {
          policyPending.current = undefined;
          setLocked(false);
          void policy.refetch();
        }
        setError(problemMessage(result.data.code));
        return;
      }
      policyPending.current = undefined;
      setLocked(false);
      setNotice('policySaved');
      setValue(undefined);
      void policy.refetch();
    } catch (e) {
      if (!retryHistoricalWrite(e)) {
        policyPending.current = undefined;
        setLocked(false);
        void policy.refetch();
      }
      setError(problemMessage(problemCodeOf(e)));
    } finally {
      setBusy(false);
    }
  }
  async function calculate() {
    const amount = parseExactMoneyInput(quantity, intl.locale, baseAsset?.decimal_places ?? 0);
    setError(undefined);
    setValue(undefined);
    if (!amount || !base || !date) {
      setError(messages.validation);
      return;
    }
    setBusy(true);
    try {
      const result = await calculateHistoricalValuation(space.id, {
        target_asset_id: quote,
        at: null,
        effective_date: date,
        timezone,
        positions: [{ asset_id: base, quantity: amount }],
      });
      if (result.status === 200) setValue(result.data);
      else setError(problemMessage(result.data.code));
    } catch (e) {
      setError(problemMessage(problemCodeOf(e)));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={styles['settingsCard']}>
      <details>
        <summary>{intl.formatMessage(messages.title)}</summary>
        <p>{intl.formatMessage(messages.intro)}</p>
        {(error || assets.error || policy.error) && (
          <FormAlert
            message={error ?? problemMessage(problemCodeOf(assets.error ?? policy.error))}
          />
        )}
        {notice && <p role="status">{intl.formatMessage(messages[notice])}</p>}
        <fieldset disabled={busy || locked}>
          <SearchableSelect
            name="historical-base"
            label={intl.formatMessage(messages.base)}
            value={base}
            options={assets.data?.map((a) => ({ id: a.id, name: label(a) })) ?? []}
            emptyLabel={intl.formatMessage(messages.choose)}
            disabled={busy || locked}
            onChange={(id) => choose('base', id)}
          />
          <SearchableSelect
            name="historical-quote"
            label={intl.formatMessage(messages.quote)}
            value={quote}
            options={assets.data?.map((a) => ({ id: a.id, name: label(a) })) ?? []}
            disabled={busy || locked}
            onChange={(id) => choose('quote', id)}
          />
        </fieldset>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void saveObservation();
          }}
        >
          <fieldset disabled={busy || locked}>
            <MoneyField
              name="historical_rate"
              label={intl.formatMessage(messages.rate, {
                base: baseAsset?.code ?? '',
                quote: quoteAsset?.code ?? '',
              })}
              decimalPlaces={30}
              value={rate}
              onChange={setRate}
            />
            <DateInput
              label={intl.formatMessage(messages.observed)}
              type="datetime-local"
              step="1"
              required
              value={observed}
              onChange={(e) => setObserved(e.target.value)}
            />
            <details>
              <summary>{intl.formatMessage(messages.advanced)}</summary>
              <label>
                {intl.formatMessage(messages.source)}
                <input
                  value={source}
                  maxLength={64}
                  pattern="[A-Za-z0-9][A-Za-z0-9._-]{0,63}"
                  required
                  onChange={(e) => setSource(e.target.value)}
                />
              </label>
              <p>{intl.formatMessage(messages.sourceHelp)}</p>
              <label>
                {intl.formatMessage(messages.priority)}
                <input
                  type="number"
                  min={0}
                  max={1000}
                  required
                  value={priority}
                  onChange={(e) => setPriority(e.target.value)}
                />
              </label>
            </details>
          </fieldset>
          <button
            type="submit"
            disabled={busy || !!policyPending.current || !base || base === quote}
          >
            {intl.formatMessage(pending.current ? messages.retry : messages.save)}
          </button>
        </form>
        <details>
          <summary>{intl.formatMessage(messages.age)}</summary>
          <p>{intl.formatMessage(messages.ageHelp)}</p>
          <label>
            {intl.formatMessage(messages.age)}
            <input
              type="number"
              min={1}
              max={policy.data?.default_max_age_seconds ?? 604800}
              disabled={busy || locked || !policy.data}
              value={
                age ??
                (policy.data?.max_age_seconds == null ? '' : String(policy.data.max_age_seconds))
              }
              onChange={(e) => setAge(e.target.value)}
            />
          </label>
          <button
            type="button"
            onClick={() => void savePolicy()}
            disabled={busy || !!pending.current || !policy.data || policy.isFetching}
          >
            {intl.formatMessage(policyPending.current ? messages.retry : messages.savePolicy)}
          </button>
        </details>
        <h4>{intl.formatMessage(messages.history)}</h4>
        {history.isError ? <FormAlert message={messages.historyFailed} /> : null}
        <button
          type="button"
          onClick={() => void history.refetch()}
          disabled={!base || base === quote || history.isFetching}
        >
          {intl.formatMessage(messages.refresh)}
        </button>
        {history.data?.observations.length === 0 && <p>{intl.formatMessage(messages.noRows)}</p>}
        <ul>
          {history.data?.observations.map((row) => (
            <li key={row.id}>
              {intl.formatMessage(messages.row, {
                date: intl.formatDate(row.observed_at, {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                  timeZone: space.timezone,
                }),
                rate: formatExactDecimal(row.rate, intl.locale),
                source: row.source,
                priority: intl.formatNumber(row.priority),
              })}
            </li>
          ))}
        </ul>
        {cursor && (
          <button type="button" onClick={() => setCursor(undefined)}>
            {intl.formatMessage(messages.first)}
          </button>
        )}
        {history.data?.next_cursor && (
          <button type="button" onClick={() => setCursor(history.data?.next_cursor ?? undefined)}>
            {intl.formatMessage(messages.next)}
          </button>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void calculate();
          }}
        >
          <fieldset disabled={busy || locked}>
            <MoneyField
              name="historical_quantity"
              label={intl.formatMessage(messages.amount)}
              value={quantity}
              onChange={(v) => {
                setQuantity(v);
                setValue(undefined);
              }}
              decimalPlaces={baseAsset?.decimal_places ?? 0}
            />
            <DateInput
              label={intl.formatMessage(messages.date)}
              type="date"
              required
              value={date}
              onChange={(e) => {
                setDate(e.target.value);
                setValue(undefined);
              }}
            />
            <label>
              {intl.formatMessage(messages.timezone)}
              <input
                value={timezone}
                required
                onChange={(e) => {
                  setTimezone(e.target.value);
                  setValue(undefined);
                }}
              />
            </label>
            <button type="submit" disabled={!base}>
              {intl.formatMessage(messages.calculate)}
            </button>
          </fieldset>
        </form>
        {value && (
          <div role="status">
            <p>
              {intl.formatMessage(messages.result, {
                amount: formatExactDecimal(value.known_subtotal, intl.locale),
                currency: quoteAsset?.code ?? '',
              })}
            </p>
            {value.incomplete && (
              <p>
                {intl.formatMessage(
                  value.positions[0]?.reason === 'stale' ? messages.stale : messages.incomplete,
                )}
              </p>
            )}
            {value.positions.map((row, index) =>
              row.observation ? (
                <p key={index}>
                  {intl.formatMessage(messages.provenance, {
                    orientation: row.orientation ?? 'direct',
                    rate: formatExactDecimal(row.observation.rate, intl.locale),
                    source: row.observation.source,
                    date: intl.formatDate(row.observation.observed_at, {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                      timeZone: timezone,
                    }),
                  })}
                </p>
              ) : null,
            )}
          </div>
        )}
      </details>
    </section>
  );
}
