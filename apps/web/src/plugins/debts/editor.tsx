import { spaceAssets } from '../../api/space-assets.js';
import { DateInput } from '../../routes/date-input.js';
import { useQuery } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import { useNavigationGuard } from '../../routes/navigation-guard.js';
import {
  createFundedDebt,
  setDebt,
  type CreateFundedDebtBody,
  type SetDebtBody,
  type Space,
} from '../../api/generated/valtally.js';
import { ApiProblem } from '../../api/http.js';
import { problemMessage } from '../../auth/problems.js';
import { problemCodeOf } from '../../auth/session.js';
import { formatExactDecimal, MoneyField, parseExactMoneyInput } from '../../i18n/money.js';
import { FormAlert } from '../../routes/credential-form.js';
import { EntryPicker } from '../../routes/entry-picker.js';
import { localToday } from '../../routes/journal-period.js';
import { OperationDrawer } from '../../routes/operation-drawer.js';
import { SearchableSelect } from '../../routes/searchable-select.js';
import ui from '../../routes/workspace.module.css';
import { debtMessages } from './messages.js';
import { useDebtAccounts, type Debt } from './shared.js';
import styles from './view.module.css';
export function DebtEditor({
  space,
  debt,
  usedAccounts,
  counterparties,
  initialCounterparty = '',
  onSaved,
  onReload,
  onClose,
}: {
  space: Space;
  debt: Debt | undefined;
  usedAccounts: string[];
  counterparties: string[];
  initialCounterparty?: string;
  onSaved: (id: string) => Promise<void>;
  onReload: () => Promise<void>;
  onClose: () => void;
}) {
  const intl = useIntl();
  const formId = useId();
  const t = (k: keyof typeof debtMessages) => intl.formatMessage(debtMessages[k]);
  const [id] = useState(() => debt?.id ?? crypto.randomUUID());
  const [direction, setDirection] = useState<'lent' | 'borrowed'>(debt?.direction ?? 'lent');
  const [counterparty, setCounterparty] = useState(debt?.counterparty ?? initialCounterparty);
  const [due, setDue] = useState(debt?.due_date ?? '');
  const [note, setNote] = useState(debt?.note ?? '');
  const [existing, setExisting] = useState(!!debt);
  const [accountId, setAccountId] = useState(debt?.account_id ?? '');
  const [assetId, setAssetId] = useState(debt?.asset.id ?? space.base_asset.id);
  const [quantity, setQuantity] = useState('');
  const [amountLocale, setAmountLocale] = useState(intl.locale);
  const [moneyAccountId, setMoneyAccountId] = useState('');
  const [date, setDate] = useState(localToday(space.timezone));
  const accounts = useDebtAccounts(space.id);
  const assets = useQuery(spaceAssets(space.id));
  const asset = assets.data?.find((a) => a.id === assetId);
  const amount = asset
    ? parseExactMoneyInput(quantity, amountLocale, asset.decimal_places)
    : undefined;
  const positive = amount !== undefined && !amount.startsWith('-') && /[1-9]/.test(amount);
  const displayedAmount =
    amountLocale !== intl.locale && amount !== undefined
      ? formatExactDecimal(amount, intl.locale)
      : quantity;
  const wallets = accounts.data?.filter(
    (a) => a.account_group === 'money' && a.asset_policy.asset.id === assetId,
  );
  const fundingRequired = !debt && !existing;
  const validFunding = positive && !!wallets?.some((a) => a.id === moneyAccountId) && !!date;
  const available = accounts.data?.filter(
    (a) =>
      a.account_group === (direction === 'lent' ? 'receivables' : 'liabilities') &&
      (!usedAccounts.includes(a.id) || a.id === debt?.account_id),
  );
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState<unknown>();
  const attempt = useRef<
    { body: SetDebtBody | CreateFundedDebtBody; key: string; committed: boolean } | undefined
  >(undefined);
  useNavigationGuard(busy || pending);
  async function save() {
    if (lock.current || (!attempt.current && fundingRequired && !validFunding)) return;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    if (!attempt.current) {
      const body: SetDebtBody = {
        expected_version: debt?.version ?? 0,
        direction,
        counterparty: counterparty.trim(),
        due_date: due || null,
        note,
        account_id: existing ? accountId : null,
        asset_id: assetId,
      };
      const command: SetDebtBody | CreateFundedDebtBody = fundingRequired
        ? {
            ...body,
            expected_version: 0,
            account_id: null,
            funding: { money_account_id: moneyAccountId, quantity: amount!, effective_date: date },
          }
        : body;
      attempt.current = { body: command, key: crypto.randomUUID(), committed: false };
    }
    setPending(true);
    try {
      const a = attempt.current;
      if (!a.committed) {
        const r = await ('funding' in a.body
          ? createFundedDebt(space.id, id, a.body, { 'idempotency-key': a.key })
          : setDebt(space.id, id, a.body, { 'idempotency-key': a.key }));
        if (r.status !== 200) throw new Error('save unavailable');
        a.committed = true;
      }
      await onSaved(id);
      setPending(false);
      onClose();
    } catch (e) {
      setError(e);
      if (
        e instanceof ApiProblem &&
        e.status < 500 &&
        !['idempotency_in_progress', 'idempotency_conflict'].includes(e.code) &&
        !attempt.current?.committed
      ) {
        attempt.current = undefined;
        setPending(false);
      }
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <OperationDrawer
      centered
      footer={
        <button
          type="submit"
          form={formId}
          className={ui['primary']}
          disabled={
            busy ||
            !counterparty.trim() ||
            (!debt && existing && !accountId) ||
            !assetId ||
            (fundingRequired && !attempt.current && !validFunding)
          }
        >
          {t(pending ? 'retry' : fundingRequired ? 'createWithTransfer' : 'save')}
        </button>
      }
      title={t(debt ? 'edit' : 'add')}
      onClose={onClose}
      canClose={!busy && !pending}
    >
      <form
        id={formId}
        className={styles['form']}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {error ? <FormAlert message={problemMessage(problemCodeOf(error))} /> : null}
        {accounts.error || assets.error ? (
          <FormAlert message={problemMessage(problemCodeOf(accounts.error ?? assets.error))} />
        ) : null}
        {error instanceof ApiProblem && error.code === 'precondition_failed' ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (lock.current) return;
              lock.current = true;
              setBusy(true);
              void onReload()
                .catch(setError)
                .finally(() => {
                  lock.current = false;
                  setBusy(false);
                });
            }}
          >
            {t('restart')}
          </button>
        ) : null}
        {pending ? <p role="status">{t('unknown')}</p> : null}
        <fieldset disabled={busy || pending} className={ui['entryFields']}>
          <div className={ui['wideField']}>
            <EntryPicker
              spaceId={space.id}
              kind="tag"
              label={t('counterparty')}
              localChoices={counterparties.map((name) => ({ id: `counterparty:${name}`, name }))}
              selected={
                counterparty
                  ? { id: `counterparty:${counterparty}`, name: counterparty }
                  : undefined
              }
              placeholder={t('findCounterparty')}
              disabled={busy || pending}
              onSelect={(choice) => setCounterparty(choice.name)}
              onCreate={(name) => setCounterparty(name.trim())}
            />
          </div>
          <label className={ui['field']}>
            {t('direction')}
            <select
              value={direction}
              disabled={!!debt}
              onChange={(e) => {
                setDirection(e.target.value as 'lent' | 'borrowed');
                setAccountId('');
              }}
            >
              <option value="lent">{t('lent')}</option>
              <option value="borrowed">{t('borrowed')}</option>
            </select>
          </label>
          {!debt ? (
            <>
              <label className={ui['field']}>
                {t('recordMode')}
                <select
                  value={existing ? 'existing' : 'new'}
                  onChange={(e) => {
                    setExisting(e.target.value === 'existing');
                    setAccountId('');
                  }}
                >
                  <option value="new">{t('newMovement')}</option>
                  <option value="existing">{t('alreadyRecorded')}</option>
                </select>
              </label>
              <p className={`${ui['muted']} ${ui['wideField']}`}>
                {t(existing ? 'linkHint' : 'newHint')}
              </p>
              {existing ? (
                <SearchableSelect
                  name="debt-account"
                  label={t('account')}
                  value={accountId}
                  options={available?.map((a) => ({ id: a.id, name: a.name })) ?? []}
                  emptyLabel={t('choose')}
                  disabled={busy || pending}
                  onChange={(id) => {
                    setAccountId(id);
                    const a = available?.find((choice) => choice.id === id);
                    if (a) setAssetId(a.asset_policy.asset.id);
                  }}
                />
              ) : (
                <SearchableSelect
                  name="debt-currency"
                  label={t('currency')}
                  value={assetId}
                  options={
                    assets.data?.map((a) => ({
                      id: a.id,
                      name: a.short_designation ?? a.display_name ?? a.code,
                    })) ?? []
                  }
                  disabled={busy || pending}
                  onChange={(id) => {
                    setAssetId(id);
                    setMoneyAccountId('');
                  }}
                />
              )}
              {!existing ? (
                <>
                  <MoneyField
                    name="debt-initial-amount"
                    label={t('amount')}
                    value={displayedAmount}
                    decimalPlaces={asset?.decimal_places ?? 0}
                    disabled={!asset}
                    onChange={(value) => {
                      setQuantity(value);
                      setAmountLocale(intl.locale);
                    }}
                  />
                  <SearchableSelect
                    name="debt-wallet"
                    label={t(direction === 'lent' ? 'lendFrom' : 'borrowInto')}
                    value={moneyAccountId}
                    options={wallets?.map((a) => ({ id: a.id, name: a.name })) ?? []}
                    emptyLabel={t('choose')}
                    disabled={busy || pending}
                    onChange={setMoneyAccountId}
                  />
                  <DateInput
                    fieldClassName={ui['field']}
                    label={t('date')}
                    type="date"
                    required
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                  />
                </>
              ) : null}
            </>
          ) : (
            <p>{intl.formatMessage(debtMessages.mapping, { name: debt.account_name })}</p>
          )}
          <details className={`${ui['optionalFields']} ${ui['wideField']}`}>
            <summary>{t('optionalDetails')}</summary>
            <DateInput
              fieldClassName={ui['field']}
              label={t('due')}
              type="date"
              value={due}
              onChange={(e) => setDue(e.target.value)}
            />
            <label className={ui['field']}>
              {t('note')}
              <textarea maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
          </details>
        </fieldset>
      </form>
    </OperationDrawer>
  );
}
