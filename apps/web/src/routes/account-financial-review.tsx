import { useQuery } from '@tanstack/react-query';
import { defineMessages, useIntl } from 'react-intl';
import { getAccountBalance, type Account, type Space } from '../api/generated/valtally.js';
import { spaceQueryKey } from '../api/space-cache.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import formStyles from '../styles/form.module.css';
import { FormAlert } from './credential-form.js';
import { useDisplayMoney } from './display-money.js';
import { displayDate } from './journal-period.js';
import { messages as common } from './workspace-messages.js';

export const financialSetupMessages = defineMessages({
  title: {
    defaultMessage: 'Account details',
    description: 'Read-only review of the financial choices stored for an account.',
  },
  back: {
    defaultMessage: 'Back to accounts',
    description: 'Return from the financial review to account management.',
  },
  assumptions: {
    defaultMessage:
      'If history was imported with provisional choices, check its currency units, asset or debt roles and opening balances before relying on the totals.',
    description:
      'Conditional reminder to review import assumptions, without inferring provenance or owner approval from current data.',
  },
  unit: {
    defaultMessage: 'Currency',
    description: 'Stored unit to which this account and its postings are bound.',
  },
  code: {
    defaultMessage: 'Currency code',
    description: 'Immutable currency code, distinct from the editable display label.',
  },
  precision: {
    defaultMessage: 'Decimal places: {count, number}',
    description: 'Exact storage precision of the account currency unit.',
  },
  role: {
    defaultMessage: 'Financial role',
    description: 'Stored asset or liability accounting role.',
  },
  asset: {
    defaultMessage: 'Asset — funds you own',
    description: 'Human-readable explanation of the asset accounting role.',
  },
  liability: {
    defaultMessage: 'Liability — amount owed',
    description: 'Human-readable explanation of the liability accounting role.',
  },
  accountType: {
    defaultMessage: 'Account type',
    description: 'Stored general, cash or bank account type.',
  },
  generic: {
    defaultMessage: 'General account',
    description: 'Generic account type; this does not assert an owner-approved real-world role.',
  },
  cash: {
    defaultMessage: 'Cash',
    description: 'Cash account type in financial review.',
  },
  bank: {
    defaultMessage: 'Bank',
    description: 'Bank account type in financial review.',
  },
  balance: {
    defaultMessage: 'Current balance',
    description:
      'Exact all-date current-revision balance read from Ledger, shown in the account natural sign.',
  },
  opening: {
    defaultMessage: 'Recorded opening',
    description: 'The actual existing opening entry, distinct from the current account balance.',
  },
  noOpening: {
    defaultMessage:
      'No opening entry is recorded. This does not confirm that the balance before the imported history was zero.',
    description:
      'Do not treat absence of a nonzero opening as owner approval of a zero starting balance.',
  },
  openingDate: {
    defaultMessage: 'Opening date: {date}',
    description: 'Effective calendar date of the recorded opening entry.',
  },
  reporting: {
    defaultMessage: 'Reporting currency',
    description:
      'The configured base reporting asset, without implying that other units have prices.',
  },
  labels: {
    defaultMessage:
      'Renaming a currency does not convert balances. Different currencies stay separate.',
    description:
      'Explain the boundary between display labels, immutable unit bindings and valuation.',
  },
  transition: {
    defaultMessage:
      'Currency and account role are read-only here. Changing them needs a separate migration that preserves history.',
    description:
      'Truthfully disclose that a financial remapping transition is not implemented in the display management screen.',
  },
});

export function AccountFinancialReview({
  account,
  space,
  compact = false,
}: {
  readonly account: Account;
  readonly space: Space;
  readonly compact?: boolean;
}) {
  const intl = useIntl();
  const money = useDisplayMoney();
  const t = (key: keyof typeof financialSetupMessages) =>
    intl.formatMessage(financialSetupMessages[key]);
  const asset = account.asset_policy.asset;
  const query = useQuery({
    queryKey: spaceQueryKey(space.id, 'financial-setup', account.id),
    retry: false,
    queryFn: async ({ signal }) => {
      const result = await getAccountBalance(space.id, account.id, { signal });
      if (result.status !== 200) throw new Error('financial setup unavailable');
      return { closing: result.data.quantity, opening: result.data.opening };
    },
  });
  const amount = (quantity: string) => {
    const natural =
      account.accounting_role !== 'liability' || quantity === '0'
        ? quantity
        : quantity.startsWith('-')
          ? quantity.slice(1)
          : `-${quantity}`;
    return money(natural, asset, intl.locale);
  };
  if (compact)
    return (
      <section aria-label={t('balance')}>
        <strong>{t('balance')}</strong>
        {query.isPending ? <p role="status">{intl.formatMessage(common.loading)}</p> : null}
        {query.isError ? (
          <>
            <FormAlert message={problemMessage(problemCodeOf(query.error))} />
            <button type="button" onClick={() => void query.refetch()}>
              {intl.formatMessage(common.retry)}
            </button>
          </>
        ) : null}
        {query.data && !query.isError ? (
          <p>
            <bdi>{amount(query.data.closing)}</bdi>
          </p>
        ) : null}
      </section>
    );
  return (
    <section>
      <h3>
        <bdi>{account.name}</bdi>
      </h3>
      <dl className={formStyles['summary']}>
        <div className={formStyles['summaryRow']}>
          <dt className={formStyles['summaryLabel']}>{t('unit')}</dt>
          <dd className={formStyles['summaryValue']}>
            <bdi>{asset.display_name ?? asset.short_designation ?? asset.code}</bdi>
          </dd>
        </div>
        <div className={formStyles['summaryRow']}>
          <dt className={formStyles['summaryLabel']}>{t('code')}</dt>
          <dd className={formStyles['summaryValue']}>
            <bdi>{asset.code}</bdi>
          </dd>
        </div>
        <div className={formStyles['summaryRow']}>
          <dt className={formStyles['summaryLabel']}>{t('accountType')}</dt>
          <dd className={formStyles['summaryValue']}>{t(account.account_type)}</dd>
        </div>
        <div className={formStyles['summaryRow']}>
          <dt className={formStyles['summaryLabel']}>{t('role')}</dt>
          <dd className={formStyles['summaryValue']}>{t(account.accounting_role)}</dd>
        </div>
        <div className={formStyles['summaryRow']}>
          <dt className={formStyles['summaryLabel']}>{t('reporting')}</dt>
          <dd className={formStyles['summaryValue']}>
            <bdi>{space.base_asset.code}</bdi>
          </dd>
        </div>
      </dl>
      <p>
        {intl.formatMessage(financialSetupMessages.precision, {
          count: asset.decimal_places,
        })}
      </p>
      {query.isPending ? <p role="status">{intl.formatMessage(common.loading)}</p> : null}
      {query.isError ? (
        <>
          <FormAlert message={problemMessage(problemCodeOf(query.error))} />
          <button
            type="button"
            onClick={() => {
              void query.refetch();
            }}
          >
            {intl.formatMessage(common.retry)}
          </button>
        </>
      ) : null}
      {query.data && !query.isError ? (
        <>
          <h4>{t('balance')}</h4>
          <p>
            <bdi>{amount(query.data.closing)}</bdi>
          </p>
          <h4>{t('opening')}</h4>
          {query.data.opening ? (
            <>
              <p>
                <bdi>{money(query.data.opening.quantity, asset, intl.locale)}</bdi>
              </p>
              <p>
                {intl.formatMessage(financialSetupMessages.openingDate, {
                  date: displayDate(query.data.opening.effective_date, intl.locale),
                })}
              </p>
            </>
          ) : (
            <p>{t('noOpening')}</p>
          )}
        </>
      ) : null}
    </section>
  );
}
