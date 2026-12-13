import { useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import {
  createPropertyObject,
  setPropertyValuation,
  type Asset,
  type Space,
} from '../api/generated/valtally.js';
import { ApiProblem } from '../api/http.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { MoneyField, parseExactMoneyInput } from '../i18n/money.js';
import { DecorationChoices } from './category-appearance.js';
import { FormAlert } from './credential-form.js';
import { DateInput } from './date-input.js';
import { localToday } from './journal-period.js';
import { messages as common } from './workspace-messages.js';
import {
  categoryLabel,
  presetCategory,
  presetIcons,
  propertyIcons,
  propertyMessages as m,
  type PropertyIcon,
  type PropertyObject,
} from './property-presentation.js';
import styles from './property.module.css';

export interface PropertyDraft {
  asset: Asset;
  object?: PropertyObject;
  category?: string;
}
type Attempt = { run: () => Promise<unknown>; id: string; committed: boolean };

export function PropertyForm({
  space,
  draft,
  categories,
  legacy,
  onBusy,
  onCancel,
  onRefresh,
  onDone,
  onReload,
}: {
  space: Space;
  draft: PropertyDraft;
  categories: string[];
  legacy: boolean;
  onBusy: (frozen: boolean) => void;
  onCancel: () => void;
  onRefresh: () => Promise<void>;
  onDone: (id: string) => void;
  onReload: () => Promise<void>;
}) {
  const intl = useIntl();
  const { asset, object } = draft;
  const [name, setName] = useState(''),
    [category, setCategory] = useState(draft.category ?? 'real_estate');
  const [custom, setCustom] = useState<string | null>(null);
  const [icon, setIcon] = useState<PropertyIcon>(
    presetCategory(category) ? presetIcons[category] : 'box',
  );
  const [date, setDate] = useState(() => localToday(space.timezone)),
    [amount, setAmount] = useState('');
  const [running, setRunning] = useState(false),
    [error, setError] = useState<unknown>(),
    [conflict, setConflict] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const lock = useRef(false),
    attempt = useRef<Attempt | undefined>(undefined);
  const frozen = running || !!attempt.current;
  const quantity = parseExactMoneyInput(amount, intl.locale, asset.decimal_places);
  const validAmount = quantity !== undefined && !quantity.startsWith('-');
  const type = custom === null ? category : custom.trim();
  const allowed = [...new Set([...Object.keys(presetIcons), ...categories, category])];
  const valid =
    validAmount &&
    !!date &&
    date <= localToday(space.timezone) &&
    (!!object || (!!name.trim() && !!type));
  async function save() {
    if (lock.current || conflict || (!attempt.current && !valid)) return;
    const replay = !!attempt.current;
    lock.current = true;
    setRunning(true);
    onBusy(!attempt.current?.committed);
    setError(undefined);
    try {
      if (!attempt.current && quantity !== undefined) {
        const headers = { 'idempotency-key': crypto.randomUUID() };
        const id = object?.id ?? crypto.randomUUID();
        const valuation = { quantity, effective_date: date };
        const run = object
          ? () =>
              setPropertyValuation(
                space.id,
                id,
                { ...valuation, expected_version: object.version },
                headers,
              )
          : () =>
              createPropertyObject(
                space.id,
                id,
                { ...valuation, name: name.trim(), category: type, icon, asset_id: asset.id },
                headers,
              );
        attempt.current = { id, run, committed: false };
      }
      const pending = attempt.current!;
      if (!pending.committed) {
        await pending.run();
        pending.committed = true;
        onBusy(false);
      }
      await onRefresh();
      attempt.current = undefined;
      // A committed form can be closed while its reads are still in flight.
      if (form.current) onDone(pending.id);
    } catch (e) {
      if (
        !attempt.current?.committed &&
        e instanceof ApiProblem &&
        e.status >= 400 &&
        e.status < 500 &&
        // An access refusal cannot settle a previous ambiguous write.
        !(replay && [401, 403, 404].includes(e.status)) &&
        ![408, 429].includes(e.status) &&
        e.code !== 'idempotency_in_progress'
      ) {
        attempt.current = undefined;
        if (e.status === 412) setConflict(true);
      }
      if (form.current && !attempt.current) onBusy(false);
      setError(e);
    } finally {
      lock.current = false;
      setRunning(false);
    }
  }
  async function reload() {
    if (lock.current) return;
    lock.current = true;
    setRunning(true);
    onBusy(true);
    try {
      await onReload();
    } catch (e) {
      setError(e);
    } finally {
      lock.current = false;
      setRunning(false);
      onBusy(false);
    }
  }
  return (
    <form
      ref={form}
      className={styles['form']}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <h2>{intl.formatMessage(object ? m.update : m.add)}</h2>
      {object ? <bdi>{object.name}</bdi> : null}
      <fieldset disabled={frozen || conflict}>
        {!object ? (
          <>
            <label className={styles['field']}>
              {intl.formatMessage(m.name)}
              <input
                name="property-name"
                required
                value={name}
                onChange={(e) => setName([...e.target.value].slice(0, 80).join(''))}
              />
            </label>
            <label className={styles['field']}>
              {intl.formatMessage(m.type)}
              <select
                name="property-type"
                value={custom === null ? String(allowed.indexOf(category)) : 'custom'}
                onChange={(e) => {
                  if (e.target.value === 'custom') {
                    setCustom('');
                    setIcon('box');
                  } else {
                    const next = allowed[Number(e.target.value)]!;
                    setCustom(null);
                    setCategory(next);
                    setIcon(presetCategory(next) ? presetIcons[next] : 'box');
                  }
                }}
              >
                {allowed.map((value, index) => (
                  <option key={value} value={index}>
                    {categoryLabel(value, intl)}
                  </option>
                ))}
                <option value="custom">{intl.formatMessage(m.custom)}</option>
              </select>
            </label>
            {custom !== null ? (
              <label className={styles['field']}>
                {intl.formatMessage(m.customName)}
                <input
                  name="property-custom-type"
                  value={custom}
                  onChange={(e) => setCustom([...e.target.value].slice(0, 40).join(''))}
                  required
                />
              </label>
            ) : null}
            <DecorationChoices
              name="property-icon"
              legend={intl.formatMessage(m.icon)}
              value={icon}
              options={propertyIcons.map((value) => ({
                icon: value,
                label: intl.formatMessage(m[value]),
              }))}
              onChange={setIcon}
            />
          </>
        ) : null}
        <div className={styles['pair']}>
          <MoneyField
            name="property-value"
            label={intl.formatMessage(m.estimate, {
              currency: asset.short_designation ?? asset.code,
            })}
            value={amount}
            decimalPlaces={asset.decimal_places}
            invalid={!!amount && !validAmount}
            errorMessage={intl.formatMessage(m.invalid)}
            onChange={setAmount}
          />
          <DateInput
            name="property-date"
            label={intl.formatMessage(m.date)}
            type="date"
            required
            value={date}
            max={localToday(space.timezone)}
            onChange={(e) => setDate(e.target.value)}
          />
        </div>
        <p className={styles['muted']}>
          {intl.formatMessage(object ? m.valuationHint : m.initialHint)}
        </p>
        {!object && legacy ? <p>{intl.formatMessage(m.legacy)}</p> : null}
      </fieldset>
      {error ? (
        <FormAlert
          message={
            conflict
              ? m.conflict
              : attempt.current?.committed
                ? m.refreshOnly
                : problemMessage(problemCodeOf(error))
          }
        />
      ) : null}
      <div className={styles['actions']}>
        {conflict ? (
          <button type="button" disabled={running} onClick={() => void reload()}>
            {intl.formatMessage(m.reload)}
          </button>
        ) : (
          <button type="submit" disabled={running || (!attempt.current && !valid)}>
            {intl.formatMessage(
              attempt.current?.committed
                ? common.retryRefresh
                : attempt.current
                  ? common.retrySave
                  : object
                    ? m.save
                    : m.create,
            )}
          </button>
        )}
        <button type="button" disabled={frozen && !attempt.current?.committed} onClick={onCancel}>
          {intl.formatMessage(common.cancel)}
        </button>
      </div>
    </form>
  );
}
