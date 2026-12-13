import { DateInput } from './date-input.js';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import {
  getAccountBalance,
  previewAccountOpening,
  type Account,
  type CommitAccountOpeningBody,
  type Space,
} from '../api/generated/valtally.js';
import { ApiProblem } from '../api/http.js';
import { spaceQueryKey } from '../api/space-cache.js';
import { MoneyField, formatExactDecimal, parseExactMoneyInput } from '../i18n/money.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { FormAlert } from './credential-form.js';
import styles from './workspace.module.css';

const messages = defineMessages({
  amount: {
    defaultMessage: 'Opening balance',
    description: 'Editable initial natural account balance.',
  },
  date: {
    defaultMessage: 'Opening balance date',
    description: 'Effective calendar date of the account opening.',
  },
  loading: {
    defaultMessage: 'Loading opening balance…',
    description: 'Status while loading the stored account opening.',
  },
});

export interface AccountOpeningHandle {
  prepare(): Promise<CommitAccountOpeningBody | undefined>;
  reset(): void;
  reload(): Promise<void>;
}

export function AccountOpeningFields({
  account,
  space,
  ref,
  onPending,
  onDirty,
}: {
  readonly account: Account;
  readonly space: Space;
  readonly ref: Ref<AccountOpeningHandle>;
  readonly onPending: (pending: boolean) => void;
  readonly onDirty?: (dirty: boolean) => void;
}) {
  const intl = useIntl();
  const asset = account.asset_policy.asset;
  const query = useQuery({
    queryKey: spaceQueryKey(space.id, 'account-opening', account.id),
    retry: false,
    queryFn: async ({ signal }) => {
      const response = await getAccountBalance(space.id, account.id, { signal });
      if (response.status !== 200) throw new Error('account opening unavailable');
      return response.data.opening ?? null;
    },
  });
  const [quantity, setQuantity] = useState('');
  const [date, setDate] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [initialized, setInitialized] = useState(false);
  const saved = useRef<{ quantity: string; date: string; revisionId?: string } | undefined>(
    undefined,
  );
  const attempt = useRef<CommitAccountOpeningBody | undefined>(undefined);
  useEffect(() => {
    // An invalidated cached opening can be stale after a successful save.
    // Initialize the editable snapshot only after its authoritative refresh.
    if (query.data === undefined || query.isFetching || query.isError || initialized) return;
    const opening = query.data;
    const initialDate =
      opening?.effective_date ??
      new Intl.DateTimeFormat('en-CA', {
        timeZone: space.timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date());
    saved.current = {
      quantity: opening?.quantity ?? '0',
      date: initialDate,
      ...(opening ? { revisionId: opening.revision_id } : {}),
    };
    setQuantity(formatExactDecimal(saved.current.quantity, intl.locale));
    setDate(initialDate);
    setInitialized(true);
  }, [query.data, query.isFetching, query.isError, initialized, intl.locale, space.timezone]);
  useEffect(() => {
    onPending(!initialized);
    return () => onPending(false);
  }, [initialized, onPending]);
  useEffect(() => {
    onDirty?.(
      initialized &&
        (parseExactMoneyInput(quantity, intl.locale, asset.decimal_places) !==
          saved.current?.quantity ||
          date !== saved.current?.date),
    );
  }, [quantity, date, initialized, intl.locale, asset.decimal_places, onDirty]);
  useImperativeHandle(ref, () => ({
    reset() {
      attempt.current = undefined;
    },
    async reload() {
      attempt.current = undefined;
      const result = await query.refetch();
      if (result.error) throw result.error;
      setInitialized(false);
    },
    async prepare() {
      const canonical = parseExactMoneyInput(quantity, intl.locale, asset.decimal_places);
      if (canonical === undefined) {
        setInvalid(true);
        throw new ApiProblem(422, 'validation_failed', '', []);
      }
      const previous = saved.current;
      if (!previous) throw new Error('account opening unavailable');
      if (previous.quantity === canonical && previous.date === date) return;
      if (!attempt.current) {
        const response = await previewAccountOpening(space.id, account.id, {
          amount: { asset_id: asset.id, quantity: canonical },
          effective_date: date,
          ...(previous.revisionId ? { expected_revision_id: previous.revisionId } : {}),
        });
        if (response.status !== 200) throw new Error('opening preview unavailable');
        if (!response.data.commit_required || !response.data.receipt) return;
        attempt.current = { command: response.data.command, receipt: response.data.receipt };
      }
      return attempt.current;
    },
  }));
  return (
    <>
      {query.error ? <FormAlert message={problemMessage(problemCodeOf(query.error))} /> : null}
      {!initialized ? <p role="status">{intl.formatMessage(messages.loading)}</p> : null}
      {query.isError ? (
        <button type="button" onClick={() => void query.refetch()}>
          {intl.formatMessage({
            defaultMessage: 'Try again',
            description: 'Retry loading the account opening.',
          })}
        </button>
      ) : null}
      <MoneyField
        name="opening_quantity"
        label={intl.formatMessage(messages.amount)}
        value={quantity}
        decimalPlaces={asset.decimal_places}
        disabled={!initialized}
        invalid={invalid}
        required
        onChange={(value) => {
          setQuantity(value);
          setInvalid(false);
          attempt.current = undefined;
        }}
      />
      <DateInput
        fieldClassName={styles['field']}
        label={intl.formatMessage(messages.date)}
        name="opening_date"
        type="date"
        value={date}
        required
        disabled={!initialized}
        onChange={(event) => {
          setDate(event.target.value);
          attempt.current = undefined;
        }}
      />
    </>
  );
}
