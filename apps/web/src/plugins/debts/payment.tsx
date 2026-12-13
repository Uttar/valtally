import { DateInput } from '../../routes/date-input.js';
import { useId, useRef, useState } from 'react';
import { useNavigationGuard } from '../../routes/navigation-guard.js';
import { useIntl } from 'react-intl';
import {
  previewTransfer,
  commitTransfer,
  type Space,
  type TransferPreview,
} from '../../api/generated/valtally.js';
import { ApiProblem } from '../../api/http.js';
import { FormAlert } from '../../routes/credential-form.js';
import { OperationDrawer } from '../../routes/operation-drawer.js';
import { SearchableSelect } from '../../routes/searchable-select.js';
import { problemMessage } from '../../auth/problems.js';
import { problemCodeOf } from '../../auth/session.js';
import {
  MoneyField,
  parseExactMoneyInput,
  formatExactDecimal,
  formatExactMoney,
} from '../../i18n/money.js';
import { displayDate, localToday } from '../../routes/journal-period.js';
import { debtMessages } from './messages.js';
import { useDebtAccounts, type Debt } from './shared.js';
import styles from './view.module.css';
import ui from '../../routes/workspace.module.css';
const atoms = (quantity: string, scale: number) => {
  const [whole, fraction = ''] = quantity.split('.');
  return BigInt(whole! + fraction.padEnd(scale, '0'));
};
export function DebtPayment({
  space,
  debt,
  repayment,
  onSaved,
  onClose,
}: {
  space: Space;
  debt: Debt;
  repayment: boolean;
  onSaved: () => Promise<void>;
  onClose: () => void;
}) {
  const intl = useIntl();
  const formId = useId();
  const t = (k: keyof typeof debtMessages) => intl.formatMessage(debtMessages[k]);
  const accounts = useDebtAccounts(space.id);
  const [wallet, setWallet] = useState('');
  const [date, setDate] = useState(localToday(space.timezone));
  const [quantity, setQuantity] = useState(
    repayment ? formatExactDecimal(debt.remaining, intl.locale) : '',
  );
  const [amountLocale, setAmountLocale] = useState(intl.locale);
  const amount = parseExactMoneyInput(quantity, amountLocale, debt.asset.decimal_places);
  const displayed =
    amountLocale !== intl.locale && amount !== undefined
      ? formatExactDecimal(amount, intl.locale)
      : quantity;
  const [preview, setPreview] = useState<TransferPreview>();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState<unknown>();
  const [pending, setPending] = useState(false);
  const attempt = useRef<{ preview: TransferPreview; key: string; committed: boolean } | undefined>(
    undefined,
  );
  useNavigationGuard(pending || busy);
  const debtIsSource = (debt.direction === 'borrowed') !== repayment;
  const valid =
    amount !== undefined &&
    atoms(amount, debt.asset.decimal_places) > 0n &&
    (!repayment ||
      atoms(amount, debt.asset.decimal_places) <= atoms(debt.remaining, debt.asset.decimal_places));
  const wallets = accounts.data?.filter(
    (a) =>
      a.id !== debt.account_id &&
      a.asset_policy.asset.id === debt.asset.id &&
      a.account_group === 'money',
  );
  async function prepare() {
    if (lock.current || !valid || !amount || !wallet) return;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const r = await previewTransfer(space.id, {
        source_account_id: debtIsSource ? debt.account_id : wallet,
        destination_account_id: debtIsSource ? wallet : debt.account_id,
        source_amount: { asset_id: debt.asset.id, quantity: amount },
        destination_amount: { asset_id: debt.asset.id, quantity: amount },
        effective_date: date,
      });
      if (r.status !== 200) throw new Error('preview unavailable');
      setPreview(r.data);
    } catch (e) {
      setError(e);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function commit() {
    if (lock.current || !preview) return;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    attempt.current ??= { preview, key: crypto.randomUUID(), committed: false };
    setPending(true);
    try {
      const a = attempt.current;
      if (!a.committed) {
        const r = await commitTransfer(
          space.id,
          { command: a.preview.command, receipt: a.preview.receipt },
          { 'idempotency-key': a.key },
        );
        if (r.status !== 201) throw new Error('commit unavailable');
        a.committed = true;
      }
      await onSaved();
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
        setPreview(undefined);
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
      compact
      footer={
        !preview ? (
          <button
            className={ui['primary']}
            type="submit"
            form={formId}
            disabled={busy || !wallet || !valid}
          >
            {t('preview')}
          </button>
        ) : (
          <div className={styles['toolbar']}>
            <button className={ui['primary']} disabled={busy} onClick={() => void commit()}>
              {t(pending ? 'retry' : 'confirm')}
            </button>
            <button disabled={busy || pending} onClick={() => setPreview(undefined)}>
              {t('back')}
            </button>
          </div>
        )
      }
      title={t(repayment ? 'repay' : 'fund')}
      onClose={onClose}
      canClose={!busy && !pending}
    >
      <div className={styles['form']}>
        <h3>
          <bdi>{debt.counterparty}</bdi>
        </h3>
        <p>{t('transferHint')}</p>
        {error ? <FormAlert message={problemMessage(problemCodeOf(error))} /> : null}
        {accounts.error ? (
          <FormAlert message={problemMessage(problemCodeOf(accounts.error))} />
        ) : null}
        {pending ? <p role="status">{t('unknown')}</p> : null}
        {!preview ? (
          <form
            id={formId}
            onSubmit={(e) => {
              e.preventDefault();
              void prepare();
            }}
          >
            <fieldset disabled={busy} className={ui['entryFields']}>
              <SearchableSelect
                name="debt-payment-wallet"
                label={t('wallet')}
                value={wallet}
                options={wallets?.map((a) => ({ id: a.id, name: a.name })) ?? []}
                emptyLabel={t('choose')}
                disabled={busy}
                onChange={setWallet}
              />
              <MoneyField
                name="debt-amount"
                label={t('amount')}
                value={displayed}
                decimalPlaces={debt.asset.decimal_places}
                onChange={(v) => {
                  setQuantity(v);
                  setAmountLocale(intl.locale);
                }}
              />
              {repayment && !valid ? <p>{t('overpayment')}</p> : null}
              <DateInput
                fieldClassName={ui['field']}
                label={t('date')}
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </fieldset>
          </form>
        ) : (
          <>
            <p>
              {intl.formatMessage(debtMessages.transferSummary, {
                amount: formatExactMoney(
                  preview.command.source_amount.quantity,
                  {
                    code: debt.asset.code,
                    decimalPlaces: debt.asset.decimal_places,
                    displayLabel: debt.asset.short_designation ?? debt.asset.display_name,
                  },
                  intl.locale,
                ),
                source: debtIsSource
                  ? debt.account_name
                  : (wallets?.find((a) => a.id === wallet)?.name ?? ''),
                destination: debtIsSource
                  ? (wallets?.find((a) => a.id === wallet)?.name ?? '')
                  : debt.account_name,
                date: displayDate(preview.command.effective_date, intl.locale),
              })}
            </p>
          </>
        )}
      </div>
    </OperationDrawer>
  );
}
