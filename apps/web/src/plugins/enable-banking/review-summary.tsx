import { defineMessages, useIntl } from 'react-intl';
import { useQuery } from '@tanstack/react-query';
import { listBankReview, type ListBankReview200ItemsItem } from '../../api/generated/valtally.js';
import { spaceQueryKey } from '../../api/space-cache.js';
import { usePluginEnabled } from '../provider.js';
import { formatExactDecimal } from '../../i18n/money.js';
import styles from './view.module.css';
export const workflowMessages = defineMessages({
  posted: { defaultMessage: 'Posted', description: 'Journal view of financial entries.' },
  review: {
    defaultMessage: 'Needs confirmation ({count})',
    description: 'Bank review journal tab; count is an exact integer string.',
  },
  empty: {
    defaultMessage: 'No bank transactions need confirmation.',
    description: 'Empty bank review queue.',
  },
  account: {
    defaultMessage: 'Valtally account',
    description: 'Destination bound to a bank account.',
  },
  choose: { defaultMessage: 'Choose an account', description: 'Unset bank account mapping.' },
  bind: {
    defaultMessage: 'Link account',
    description: 'Save bank account mapping before loading.',
  },
  frequency: {
    defaultMessage: 'Load transactions and balances',
    description: 'Automatic bank refresh frequency label.',
  },
  interval: {
    defaultMessage:
      '{hours, select, manual {Manually} 6 {Every 6 hours} 12 {Every 12 hours} 24 {Daily} other {Weekly}}',
    description: 'Bank data refresh frequency options.',
  },
  save: { defaultMessage: 'Save', description: 'Save bank sync settings.' },
  saved: { defaultMessage: 'Settings saved.', description: 'Bank sync settings success.' },
  create: {
    defaultMessage: 'Create a matching currency account',
    description: 'Link to account setup when no matching bank destination exists.',
  },
  hint: {
    defaultMessage:
      'New transactions wait for your confirmation in the journal. Loading never changes the opening balance.',
    description: 'Account mapping and sync boundary.',
  },
  journal: {
    defaultMessage: 'Review in journal',
    description: 'Go from bank setup to journal review.',
  },
  source: { defaultMessage: 'Bank account', description: 'Journal bank source selector.' },
  failed: {
    defaultMessage:
      'The last load failed. Check the bank connection; the saved history is retained.',
    description: 'Persistent bank sync failure.',
  },
  incomplete: {
    defaultMessage:
      'Some history loads are incomplete. Open the saved loads to resume them or request a narrower date range; recent automatic loads continue separately.',
    description: 'Persistent incomplete bank history warning.',
  },
  expired: {
    defaultMessage: 'Bank authorization expired. Reconnect in Settings.',
    description: 'Bank authorization expiry.',
  },
  sourceCount: {
    defaultMessage: '{name} ({count})',
    description: 'Bank source label with pending operation count, an exact integer string.',
  },
  setupLink: {
    defaultMessage: '<settings>Open bank connections</settings>',
    description: 'Link to configure an unmapped bank account.',
  },
  unmapped: {
    defaultMessage: 'Link this bank account in Settings before loading transactions.',
    description: 'Unmapped bank account in journal.',
  },
  settings: {
    defaultMessage: 'Bank connection settings',
    description: 'Link to Enable Banking settings.',
  },
  connected: { defaultMessage: 'Bank connected', description: 'Account connection badge.' },
  mismatch: {
    defaultMessage: 'Balance differs',
    description: 'Bank booked balance differs from current journal.',
  },
  matches: {
    defaultMessage: 'Balance matches',
    description: 'Last bank booked observation equals current journal.',
  },
  unknown: {
    defaultMessage: 'No booked balance yet',
    description: 'No comparable bank observation; available balance is not treated as booked.',
  },
  detail: {
    defaultMessage: 'Bank: {bank}. In Valtally: {ledger}. Difference: {difference}.',
    description: 'Exact same-currency balance comparison.',
  },
  observed: {
    defaultMessage: 'The bank balance as of {time} is compared with the current journal balance.',
    description: 'Freshness limitation on balance comparison.',
  },
  pending: {
    defaultMessage: '{count} transactions require confirmation.',
    description: 'Bank queue count; exact integer string.',
  },
  suggested: {
    defaultMessage:
      '{source, select, history {Suggested from your transactions} other {Suggested from the merchant dictionary}}',
    description: 'Explain deterministic category suggestion.',
  },
});
export function useBankReview(spaceId: string) {
  const enabled = usePluginEnabled('enable-banking');
  const query = useQuery({
    queryKey: spaceQueryKey(spaceId, 'bank-review'),
    enabled,
    refetchInterval: 60_000,
    queryFn: async ({ signal }) => {
      const items: ListBankReview200ItemsItem[] = [];
      let cursor: string | undefined;
      do {
        const r = await listBankReview(spaceId, cursor ? { cursor } : {}, { signal });
        if (r.status !== 200) throw new Error('bank_review_unavailable');
        items.push(...r.data.items);
        cursor = r.data.next_cursor ?? undefined;
      } while (cursor);
      return items;
    },
  });
  return { ...query, data: enabled ? query.data : undefined };
}
export function BankBalanceStatus({
  source,
  timezone,
}: {
  source: ListBankReview200ItemsItem;
  timezone: string;
}) {
  const intl = useIntl(),
    f = intl.formatMessage,
    c = source.comparison;
  return (
    <details className={styles['coverage']}>
      <summary>
        {f(
          c
            ? c.matches
              ? workflowMessages.matches
              : workflowMessages.mismatch
            : workflowMessages.unknown,
        )}
      </summary>
      {c ? (
        <>
          <p>
            {f(workflowMessages.detail, {
              bank: formatExactDecimal(c.bank_quantity, intl.locale) + ' ' + source.currency,
              ledger: formatExactDecimal(c.ledger_quantity, intl.locale) + ' ' + source.currency,
              difference: formatExactDecimal(c.difference, intl.locale) + ' ' + source.currency,
            })}
          </p>
          <p>
            {f(workflowMessages.observed, {
              time: intl.formatDate(c.observed_at, {
                dateStyle: 'medium',
                timeStyle: 'short',
                timeZone: timezone,
              }),
            })}
          </p>
        </>
      ) : null}
      {source.history_incomplete ? <p>{f(workflowMessages.incomplete)}</p> : null}
      <p>{f(workflowMessages.pending, { count: source.pending_count })}</p>
      {source.expired ? (
        <p>{f(workflowMessages.expired)}</p>
      ) : source.sync_failed ? (
        <p>{f(workflowMessages.failed)}</p>
      ) : null}
    </details>
  );
}
