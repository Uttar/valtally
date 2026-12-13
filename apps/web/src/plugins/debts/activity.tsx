import { DateInput } from '../../routes/date-input.js';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useIntl } from 'react-intl';
import {
  listJournal,
  type ListJournal200OperationsItem,
  type Space,
} from '../../api/generated/valtally.js';
import { spaceQueryKey } from '../../api/space-cache.js';
import { problemMessage } from '../../auth/problems.js';
import { problemCodeOf } from '../../auth/session.js';
import { formatExactMoney } from '../../i18n/money.js';
import { FormAlert } from '../../routes/credential-form.js';
import { displayDate } from '../../routes/journal-period.js';
import { messages as common } from '../../routes/workspace-messages.js';
import ui from '../../routes/workspace.module.css';
import { mergeDebtActivityPages } from './activity-page.js';
import { debtMessages } from './messages.js';
import type { Debt } from './shared.js';
import styles from './view.module.css';

export function DebtActivity({
  space,
  debts,
  ready,
  from,
  to,
  onFrom,
  onTo,
  onOperation,
}: {
  space: Space;
  debts: Debt[];
  ready: boolean;
  from: string;
  to: string;
  onFrom: (value: string) => void;
  onTo: (value: string) => void;
  onOperation: (operation: ListJournal200OperationsItem) => void;
}) {
  const intl = useIntl();
  const t = (key: keyof typeof debtMessages) => intl.formatMessage(debtMessages[key]);
  const accounts = [...new Set(debts.map((debt) => debt.account_id))].sort();
  const query = useInfiniteQuery({
    queryKey: spaceQueryKey(space.id, 'debt-activity', accounts, from, to),
    enabled: ready,
    initialPageParam: undefined as
      { cursor: string; ledger_version: string; selections: Record<string, string> } | undefined,
    queryFn: async ({ pageParam, signal }) => {
      const pages = [];
      // Bound request concurrency when a counterparty has many separate debts.
      for (let offset = 0; offset < accounts.length; offset += 4) {
        pages.push(
          ...(await Promise.all(
            accounts.slice(offset, offset + 4).map(async (account_id) => {
              const result = await listJournal(
                space.id,
                {
                  account_id,
                  order: 'desc',
                  limit: '50',
                  ...(pageParam
                    ? {
                        cursor: pageParam.cursor,
                        ledger_version: pageParam.ledger_version,
                        selection_version: pageParam.selections[account_id],
                      }
                    : {}),
                  ...(from ? { from } : {}),
                  ...(to ? { to } : {}),
                },
                { signal },
              );
              if (result.status !== 200) throw new Error('debt activity unavailable');
              return { ...result.data, account_id };
            }),
          )),
        );
      }
      if (new Set(pages.map((page) => page.ledger_version)).size > 1)
        throw new Error('debt activity changed during read');
      return {
        ...mergeDebtActivityPages(pages),
        ledger_version: pages[0]?.ledger_version ?? '0',
        selections: Object.fromEntries(
          pages.map((page) => [page.account_id, page.selection_version]),
        ),
      };
    },
    getNextPageParam: (page) =>
      page.next_cursor
        ? {
            cursor: page.next_cursor,
            ledger_version: page.ledger_version,
            selections: page.selections,
          }
        : undefined,
  });
  const operations = query.data?.pages.flatMap((page) => page.operations) ?? [];
  return (
    <section aria-label={t('operations')}>
      <div className={styles['toolbar']}>
        <DateInput
          fieldClassName={ui['field']}
          label={intl.formatMessage(common.from)}
          type="date"
          value={from}
          max={to || undefined}
          onChange={(e) => onFrom(e.target.value)}
        />
        <DateInput
          fieldClassName={ui['field']}
          label={intl.formatMessage(common.to)}
          type="date"
          value={to}
          min={from || undefined}
          onChange={(e) => onTo(e.target.value)}
        />
        <button disabled={query.isFetching} onClick={() => void query.refetch()}>
          {t('refresh')}
        </button>
      </div>
      {query.error ? <FormAlert message={problemMessage(problemCodeOf(query.error))} /> : null}
      {query.isPending ? <p role="status">{t('loadingOperations')}</p> : null}
      {query.isSuccess && !operations.length ? <p>{t('noOperations')}</p> : null}
      {operations.length > 0 ? (
        <table className={`${ui['table']} ${styles['activityTable']}`}>
          <caption className={styles['tableCaption']}>{t('operations')}</caption>
          <thead>
            <tr>
              <th>{intl.formatMessage(common.date)}</th>
              <th>{t('operationAccounts')}</th>
              <th>{t('operations')}</th>
            </tr>
          </thead>
          <tbody>
            {operations.map((operation) => (
              <tr key={operation.id}>
                <td>{displayDate(operation.effective_date, intl.locale)}</td>
                <td>
                  {operation.legs.map((leg) => (
                    <div key={leg.account_id} className={styles['operationLeg']}>
                      <bdi>{leg.account_name}</bdi>
                      <bdi>
                        {formatExactMoney(
                          leg.quantity,
                          {
                            code: leg.asset.code,
                            decimalPlaces: leg.asset.decimal_places,
                            displayLabel: leg.asset.short_designation ?? leg.asset.display_name,
                          },
                          intl.locale,
                        )}
                      </bdi>
                    </div>
                  ))}
                  {operation.comment ? (
                    <p className={ui['muted']}>
                      <bdi>{operation.comment}</bdi>
                    </p>
                  ) : null}
                </td>
                <td>
                  <button onClick={() => onOperation(operation)}>
                    {intl.formatMessage(common.details)}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {query.hasNextPage ? (
        <button disabled={query.isFetching} onClick={() => void query.fetchNextPage()}>
          {t('moreOperations')}
        </button>
      ) : null}
    </section>
  );
}
