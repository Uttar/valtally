import { DateInput } from './date-input.js';
import { groupOf } from './account-groups.js';
import { useDisplayMoney } from './display-money.js';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { defineMessages, FormattedMessage, useIntl } from 'react-intl';

import {
  commitAccountOpening,
  previewAccountOpening,
  useGetAccountBalance,
  type Account,
  type AccountAsset,
  type AccountOpeningCommand,
  type AccountOpeningPreview,
  type Space,
} from '../api/generated/valtally.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { MoneyField, parseExactMoneyInput } from '../i18n/money.js';
import styles from '../styles/form.module.css';
import { FormAlert } from './credential-form.js';

const messages = defineMessages({
  title: {
    defaultMessage: 'Opening and balance for <account>{name}</account>',
    description: 'Heading for the opening and balance panel for one selected account.',
  },
  lede: {
    defaultMessage: 'Check the current balance and the proposed opening entry before confirming.',
    description: 'Explanation of the explicit opening preview and confirmation flow.',
  },
  loadingBalance: {
    defaultMessage: 'Loading balance…',
    description: 'Status shown while one selected account balance is loading.',
  },
  retryBalance: {
    defaultMessage: 'Try loading balance again',
    description: 'Button that retries the selected account balance read.',
  },
  ledgerBalance: {
    defaultMessage: 'Current balance: <value>{money}</value>',
    description: 'Debit-positive current balance of an asset account.',
  },
  amountOwed: {
    defaultMessage: 'Amount owed: <value>{money}</value>',
    description: 'Natural current balance of a liability account.',
  },
  naturalQuantity: {
    defaultMessage: 'Opening balance',
    description: 'Initial natural balance at the selected opening date.',
  },
  receivableQuantity: {
    defaultMessage: 'Amount owed to you',
    description: 'Positive natural receivable opening amount.',
  },
  liabilityQuantity: {
    defaultMessage: 'Amount you owe',
    description: 'Positive natural liability opening amount.',
  },
  recordedQuantity: {
    defaultMessage: 'Opening recorded value',
    description: 'Recorded investment or property opening value, not a market appraisal.',
  },
  effectiveDate: {
    defaultMessage: 'Effective date',
    description: 'Label for the local effective date of an opening.',
  },
  preview: {
    defaultMessage: 'Preview opening balance',
    description: 'Button that previews an opening without writing financial data.',
  },
  previewing: {
    defaultMessage: 'Preparing opening balance preview…',
    description: 'Button label while the opening preview is being requested.',
  },
  consequences: {
    defaultMessage: 'Complete consequences',
    description: 'Heading above the balanced posting consequences of an opening preview.',
  },
  accountPosting: {
    defaultMessage: 'Account posting: <value>{money}</value>',
    description: 'The user-account posting leg shown in an opening preview.',
  },
  equityPosting: {
    defaultMessage: 'Opening equity posting: <value>{money}</value>',
    description: 'The hidden opening-equity posting leg shown in an opening preview.',
  },
  projectedBalance: {
    defaultMessage: 'Projected balance: <value>{money}</value>',
    description: 'Projected natural balance of an asset account after the opening.',
  },
  projectedAmountOwed: {
    defaultMessage: 'Projected amount owed: <value>{money}</value>',
    description: 'Projected natural amount owed by a liability account after the opening.',
  },
  zeroOpening: {
    defaultMessage: 'A zero balance needs no opening entry or confirmation.',
    description: 'Explanation shown for a zero-valued opening preview.',
  },
  confirm: {
    defaultMessage: 'Confirm these consequences',
    description: 'Distinct button that confirms the exact previewed posting consequences.',
  },
  commit: {
    defaultMessage: 'Record opening balance',
    description: 'Button that commits the unchanged, explicitly confirmed opening.',
  },
  committing: {
    defaultMessage: 'Recording opening balance…',
    description: 'Button label while the confirmed opening is being committed.',
  },
  committed: {
    defaultMessage: 'Opening balance recorded.',
    description: 'Accessible confirmation after the opening and refreshed balance are saved.',
  },
});

type SafePreview = Omit<AccountOpeningPreview, 'receipt'>;

interface PreviewState {
  readonly preview: SafePreview;
  readonly receipt: string | null;
  readonly idempotencyKey: string;
}

const RETRYABLE_COMMIT_CODES = new Set(['idempotency_in_progress', 'internal_error', 'unexpected']);

function OpeningConsequences({
  headingId,
  preview,
  asset,
  hasReceipt,
  confirmed,
  onConfirm,
}: {
  readonly headingId: string;
  readonly preview: SafePreview | undefined;
  readonly asset: AccountAsset;
  readonly hasReceipt: boolean;
  readonly confirmed: boolean;
  readonly onConfirm: () => void;
}): ReactNode {
  const intl = useIntl();
  const displayMoney = useDisplayMoney();
  if (preview === undefined) return null;
  const money = (quantity: string) => displayMoney(quantity, asset, intl.locale);

  return (
    <section aria-labelledby={headingId} className={styles['accountSection']}>
      <h4 id={headingId}>{intl.formatMessage(messages.consequences)}</h4>
      {preview.consequences.length === 0 ? (
        <p>{intl.formatMessage(messages.zeroOpening)}</p>
      ) : (
        <ul>
          {preview.consequences.map((consequence) => (
            <li key={consequence.leg}>
              <FormattedMessage
                {...(consequence.leg === 'account'
                  ? messages.accountPosting
                  : messages.equityPosting)}
                values={{
                  money: money(consequence.quantity),
                  value: (chunks) => <bdi dir="auto">{chunks}</bdi>,
                }}
              />
            </li>
          ))}
        </ul>
      )}
      <p>
        <FormattedMessage
          {...(preview.account.accounting_role === 'liability'
            ? messages.projectedAmountOwed
            : messages.projectedBalance)}
          values={{
            money: money(preview.projected_balance.natural_quantity),
            value: (chunks) => <bdi dir="auto">{chunks}</bdi>,
          }}
        />
      </p>
      {preview.commit_required && hasReceipt && !confirmed ? (
        <button className={styles['submit']} type="button" onClick={onConfirm}>
          {intl.formatMessage(messages.confirm)}
        </button>
      ) : null}
    </section>
  );
}

export function OpeningBalance({
  account,
  space,
}: {
  readonly account: Account;
  readonly space: Space;
}): ReactNode {
  const intl = useIntl();
  const displayMoney = useDisplayMoney();
  const headingId = useId();
  const dateId = useId();
  const previewController = useRef<AbortController | undefined>(undefined);
  const commitController = useRef<AbortController | undefined>(undefined);
  const generation = useRef(0);
  const balanceQuery = useGetAccountBalance(space.id, account.id);
  const [quantity, setQuantity] = useState('');
  const [quantityInvalid, setQuantityInvalid] = useState(false);
  const [effectiveDate, setEffectiveDate] = useState('');
  const [previewState, setPreviewState] = useState<PreviewState | undefined>(undefined);
  const [confirmed, setConfirmed] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [previewError, setPreviewError] = useState<unknown>(null);
  const [commitError, setCommitError] = useState<unknown>(null);
  const [committed, setCommitted] = useState(false);
  const [balanceRefreshState, setBalanceRefreshState] = useState<'idle' | 'refreshing' | 'failed'>(
    'idle',
  );
  const balanceRefreshing = balanceRefreshState === 'refreshing';

  useEffect(
    () => () => {
      generation.current += 1;
      previewController.current?.abort();
      commitController.current?.abort();
    },
    [],
  );

  const clearPreview = (): void => {
    generation.current += 1;
    previewController.current?.abort();
    setPreviewState(undefined);
    setConfirmed(false);
    setPreviewing(false);
    setPreviewError(null);
    setCommitError(null);
    setCommitted(false);
    if (balanceRefreshState === 'refreshing') setBalanceRefreshState('failed');
  };

  const command = (canonicalQuantity: string): AccountOpeningCommand => ({
    amount: {
      asset_id: account.asset_policy.asset.id,
      quantity: canonicalQuantity,
    },
    effective_date: effectiveDate,
  });

  const submitPreview = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (balanceRefreshing) return;
    const canonicalQuantity = parseExactMoneyInput(
      quantity,
      intl.locale,
      account.asset_policy.asset.decimal_places,
    );
    if (canonicalQuantity === undefined) {
      setQuantityInvalid(true);
      return;
    }
    setQuantityInvalid(false);
    const requestGeneration = generation.current + 1;
    generation.current = requestGeneration;
    previewController.current?.abort();
    const controller = new AbortController();
    previewController.current = controller;
    setPreviewState(undefined);
    setConfirmed(false);
    setCommitted(false);
    setCommitError(null);
    setPreviewError(null);
    setPreviewing(true);
    try {
      const response = await previewAccountOpening(
        space.id,
        account.id,
        command(canonicalQuantity),
        { signal: controller.signal },
      );
      if (generation.current !== requestGeneration) return;
      if (response.status !== 200) return;
      const { receipt, ...safePreview } = response.data;
      setPreviewState({
        preview: safePreview,
        receipt,
        idempotencyKey: globalThis.crypto.randomUUID(),
      });
    } catch (error) {
      if (generation.current === requestGeneration && !controller.signal.aborted) {
        setPreviewError(error);
      }
    } finally {
      if (generation.current === requestGeneration) setPreviewing(false);
    }
  };

  const refreshCommittedBalance = async (requestGeneration: number): Promise<void> => {
    if (generation.current !== requestGeneration) return;
    setBalanceRefreshState('refreshing');
    setCommitted(false);
    try {
      const result = await balanceQuery.refetch();
      if (generation.current !== requestGeneration) return;
      if (result.error !== null || result.data?.status !== 200) {
        setBalanceRefreshState('failed');
        return;
      }
      setBalanceRefreshState('idle');
      setCommitted(true);
    } catch {
      if (generation.current === requestGeneration) setBalanceRefreshState('failed');
    }
  };

  const submitCommit = async (): Promise<void> => {
    const current = previewState;
    if (current?.preview.commit_required !== true || current.receipt === null || !confirmed) return;
    const requestGeneration = generation.current;
    commitController.current?.abort();
    const controller = new AbortController();
    commitController.current = controller;
    setCommitError(null);
    setCommitting(true);
    try {
      await commitAccountOpening(
        space.id,
        account.id,
        { command: current.preview.command, receipt: current.receipt },
        { 'idempotency-key': current.idempotencyKey },
        { signal: controller.signal },
      );
      if (generation.current !== requestGeneration) return;
      setPreviewState(undefined);
      setConfirmed(false);
      await refreshCommittedBalance(requestGeneration);
    } catch (error) {
      if (generation.current !== requestGeneration || controller.signal.aborted) return;
      setCommitError(error);
      if (!RETRYABLE_COMMIT_CODES.has(problemCodeOf(error))) {
        setPreviewState(undefined);
        setConfirmed(false);
      }
    } finally {
      if (generation.current === requestGeneration) setCommitting(false);
    }
  };

  const balance =
    balanceRefreshState === 'idle' && balanceQuery.data?.status === 200
      ? balanceQuery.data.data
      : undefined;
  const preview = previewState?.preview;
  const balanceMoney =
    balance === undefined
      ? undefined
      : displayMoney(
          balance.presentation === 'amount_owed' ? balance.natural_quantity : balance.quantity,
          balance.asset,
          intl.locale,
        );

  return (
    <section aria-labelledby={headingId} className={styles['accountSection']}>
      <h3 id={headingId}>
        <FormattedMessage
          {...messages.title}
          values={{
            name: account.name,
            account: (chunks) => <bdi dir="auto">{chunks}</bdi>,
          }}
        />
      </h3>
      <p>{intl.formatMessage(messages.lede)}</p>
      {balanceQuery.error === null ? null : (
        <FormAlert message={problemMessage(problemCodeOf(balanceQuery.error))} />
      )}
      {balanceRefreshState === 'refreshing' || (balance === undefined && balanceQuery.isPending) ? (
        <p role="status">{intl.formatMessage(messages.loadingBalance)}</p>
      ) : balance === undefined ? (
        <button
          className={styles['submit']}
          type="button"
          disabled={balanceQuery.isFetching}
          onClick={() => {
            if (balanceRefreshState === 'failed') {
              void refreshCommittedBalance(generation.current);
            } else {
              void balanceQuery.refetch();
            }
          }}
        >
          {intl.formatMessage(messages.retryBalance)}
        </button>
      ) : (
        <p>
          <FormattedMessage
            {...(balance.presentation === 'amount_owed'
              ? messages.amountOwed
              : messages.ledgerBalance)}
            values={{
              money: balanceMoney,
              value: (chunks) => <bdi dir="auto">{chunks}</bdi>,
            }}
          />
        </p>
      )}

      <form onSubmit={(event) => void submitPreview(event)}>
        <MoneyField
          name="quantity"
          label={intl.formatMessage(
            groupOf(account) === 'receivables'
              ? messages.receivableQuantity
              : groupOf(account) === 'liabilities'
                ? messages.liabilityQuantity
                : groupOf(account) === 'investments' || groupOf(account) === 'property'
                  ? messages.recordedQuantity
                  : messages.naturalQuantity,
          )}
          value={quantity}
          decimalPlaces={account.asset_policy.asset.decimal_places}
          disabled={committing || balanceRefreshing}
          invalid={quantityInvalid}
          onChange={(value) => {
            setQuantity(value);
            setQuantityInvalid(false);
            clearPreview();
          }}
        />
        <div className={styles['field']}>
          <label className={styles['label']} htmlFor={dateId}>
            {intl.formatMessage(messages.effectiveDate)}
          </label>
          <DateInput
            className={styles['input']}
            id={dateId}
            name="effective_date"
            type="date"
            required
            disabled={committing || balanceRefreshing}
            value={effectiveDate}
            onChange={(event) => {
              setEffectiveDate(event.target.value);
              clearPreview();
            }}
          />
        </div>
        {previewError === null ? null : (
          <FormAlert message={problemMessage(problemCodeOf(previewError))} />
        )}
        <button
          className={styles['submit']}
          type="submit"
          disabled={previewing || committing || balanceRefreshing}
        >
          {intl.formatMessage(previewing ? messages.previewing : messages.preview)}
        </button>
      </form>

      <OpeningConsequences
        headingId={`${headingId}-consequences`}
        preview={preview}
        asset={account.asset_policy.asset}
        hasReceipt={previewState?.receipt !== null}
        confirmed={confirmed}
        onConfirm={() => setConfirmed(true)}
      />

      {commitError === null ? null : (
        <FormAlert message={problemMessage(problemCodeOf(commitError))} />
      )}
      {preview?.commit_required === true && confirmed ? (
        <button
          className={styles['submit']}
          type="button"
          disabled={committing}
          onClick={() => void submitCommit()}
        >
          {intl.formatMessage(committing ? messages.committing : messages.commit)}
        </button>
      ) : null}
      {committed ? <p role="status">{intl.formatMessage(messages.committed)}</p> : null}
    </section>
  );
}
