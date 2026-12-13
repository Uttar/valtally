import { useBankReview, workflowMessages } from './review-summary.js';
import { spaceQueryKey } from '../../api/space-cache.js';
import { useState } from 'react';
import { useIntl } from 'react-intl';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import {
  listAccounts,
  setBankAccountSettings,
  type ListBankReview200ItemsItem,
} from '../../api/generated/valtally.js';
import { FormAlert } from '../../routes/credential-form.js';
import { problemMessage } from '../../auth/problems.js';
import { problemCodeOf } from '../../auth/session.js';
import { useNavigationGuard } from '../../routes/navigation-guard.js';
import { IntegrationAccountField, SyncIntervalField } from '../integrations/settings-fields.js';
import styles from './view.module.css';
export function BankAccountSettings({ spaceId, sourceId }: { spaceId: string; sourceId: string }) {
  const review = useBankReview(spaceId),
    source = review.data?.find((s) => s.id === sourceId);
  return source ? (
    <BankSettingsForm key={source.id} spaceId={spaceId} source={source} />
  ) : review.isError ? (
    <FormAlert message={problemMessage(problemCodeOf(review.error))} />
  ) : null;
}
function BankSettingsForm({
  spaceId,
  source,
}: {
  spaceId: string;
  source: ListBankReview200ItemsItem;
}) {
  const intl = useIntl(),
    f = intl.formatMessage,
    cache = useQueryClient();
  const [account, setAccount] = useState(source.account_id ?? ''),
    [hours, setHours] = useState(String(source.sync_interval_hours ?? 'manual')),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>();
  const dirty =
    account !== (source.account_id ?? '') ||
    hours !== String(source.sync_interval_hours ?? 'manual');
  useNavigationGuard(busy || dirty);
  const accounts = useQuery({
    queryKey: spaceQueryKey(spaceId, 'bank-mapping-accounts'),
    queryFn: async () => {
      const all = [];
      let cursor: string | undefined;
      do {
        const r = await listAccounts(spaceId, {
          limit: '200',
          state: 'active',
          ...(cursor ? { cursor } : {}),
        });
        if (r.status !== 200) throw new Error('accounts_unavailable');
        all.push(...r.data.accounts);
        cursor = r.data.next_cursor ?? undefined;
      } while (cursor);
      return all;
    },
  });
  const eligible = (accounts.data ?? []).filter(
    (a) => a.asset_policy.asset.kind === 'fiat' && a.asset_policy.asset.code === source.currency,
  );
  return (
    <form
      className={styles['mapping']}
      onSubmit={(e) => {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        setError(undefined);
        void setBankAccountSettings(spaceId, source.id, {
          account_id: account,
          expected_version: source.version,
          sync_interval_hours: hours === 'manual' ? null : (Number(hours) as 6 | 12 | 24 | 168),
        })
          .then(async () => {
            await cache.invalidateQueries({ queryKey: spaceQueryKey(spaceId, 'bank-review') });
          })
          .catch(setError)
          .finally(() => setBusy(false));
      }}
    >
      <IntegrationAccountField
        name="bank-binding-account"
        value={account}
        options={[
          ...(source.account_id && !eligible.some((a) => a.id === source.account_id)
            ? [{ id: source.account_id, name: source.account_name ?? source.account_id }]
            : []),
          ...eligible.map((a) => ({ id: a.id, name: a.name })),
        ]}
        disabled={busy || !!source.account_id}
        onChange={setAccount}
      />
      <SyncIntervalField value={hours} disabled={busy} onChange={setHours} />
      <button disabled={busy || !account} type="submit">
        {f(source.account_id ? workflowMessages.save : workflowMessages.bind)}
      </button>
      {error ? <FormAlert message={problemMessage(problemCodeOf(error))} /> : null}
      {accounts.isError ? (
        <FormAlert message={problemMessage(problemCodeOf(accounts.error))} />
      ) : null}
      {!source.account_id ? <Link to="/?view=accounts">{f(workflowMessages.create)}</Link> : null}
      <p>{f(workflowMessages.hint)}</p>
      <Link to={'/?view=journal&review=all&source=' + encodeURIComponent('bank:' + source.id)}>
        {f(workflowMessages.journal)}
      </Link>
    </form>
  );
}
