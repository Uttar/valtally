import { useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import { useNavigationGuard } from '../../routes/navigation-guard.js';
import { deleteDebt } from '../../api/generated/valtally.js';
import { ApiProblem } from '../../api/http.js';
import { problemMessage } from '../../auth/problems.js';
import { problemCodeOf } from '../../auth/session.js';
import { FormAlert } from '../../routes/credential-form.js';
import { OperationDrawer } from '../../routes/operation-drawer.js';
import { formatExactMoney } from '../../i18n/money.js';
import ui from '../../routes/workspace.module.css';
import { debtMessages } from './messages.js';
import type { Debt } from './shared.js';

export function DebtDeletion({
  spaceId,
  debt,
  ledgerVersion,
  onClose,
  onReload,
  onDeleted,
}: {
  spaceId: string;
  debt: Debt;
  ledgerVersion: string;
  onClose: () => void;
  onReload: () => Promise<void>;
  onDeleted: () => Promise<void>;
}) {
  const intl = useIntl();
  const t = (key: keyof typeof debtMessages) => intl.formatMessage(debtMessages[key]);
  const lock = useRef(false);
  const attempt = useRef<{ key: string; committed: boolean } | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>();
  const stale =
    !attempt.current?.committed &&
    error instanceof ApiProblem &&
    ['precondition_failed', 'not_found'].includes(error.code);
  useNavigationGuard(busy || pending);
  async function remove() {
    if (lock.current || stale) return;
    lock.current = true;
    setBusy(true);
    setPending(true);
    setError(undefined);
    attempt.current ??= { key: crypto.randomUUID(), committed: false };
    try {
      const a = attempt.current;
      if (!a.committed) {
        const result = await deleteDebt(
          spaceId,
          debt.id,
          {
            expected_version: debt.version,
            expected_ledger_version: ledgerVersion,
          },
          { 'idempotency-key': a.key },
        );
        if (result.status !== 200) throw new Error('deletion outcome unavailable');
        a.committed = true;
      }
      await onDeleted();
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
  async function reload() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await onReload();
      onClose();
    } catch (e) {
      setError(e);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <OperationDrawer
      centered
      compact
      title={t('delete')}
      onClose={onClose}
      canClose={!busy && !pending}
      footer={
        <>
          <button disabled={busy || pending} onClick={onClose}>
            {t('cancelDelete')}
          </button>
          {stale ? (
            <button disabled={busy} onClick={() => void reload()}>
              {t('reloadDelete')}
            </button>
          ) : (
            <button className={ui['primary']} disabled={busy} onClick={() => void remove()}>
              {t(pending ? 'retry' : 'deleteConfirm')}
            </button>
          )}
        </>
      }
    >
      <p>
        <strong>
          <bdi>{debt.counterparty}</bdi>
        </strong>
      </p>
      <p>{t(debt.direction)}</p>
      <p>
        <bdi>{debt.account_name}</bdi>
      </p>
      <dl>
        <dt>{t('remaining')}</dt>
        <dd>
          {formatExactMoney(
            debt.remaining,
            {
              code: debt.asset.code,
              decimalPlaces: debt.asset.decimal_places,
              displayLabel: debt.asset.short_designation ?? debt.asset.display_name,
            },
            intl.locale,
          )}
        </dd>
      </dl>
      <p>{t('deleteWarning')}</p>
      {error ? <FormAlert message={problemMessage(problemCodeOf(error))} /> : null}
    </OperationDrawer>
  );
}
