import { useEffect, useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import { Link, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import {
  listCryptoConnections,
  type Space,
  type ListCryptoConnections200ItemsItem,
} from '../../api/generated/valtally.js';
import { spaceQueryKey } from '../../api/space-cache.js';
import { SearchableSelect } from '../../routes/searchable-select.js';
import { FormAlert } from '../../routes/credential-form.js';
import { problemCodeOf } from '../../auth/session.js';
import { problemMessage } from '../../auth/problems.js';
import { PluginBoundary, usePluginEnabled } from '../provider.js';
import { useBankReview, workflowMessages } from '../enable-banking/review-summary.js';
import { BankHistory } from '../enable-banking/history.js';
import { CryptoReviewJournal } from '../crypto/review.js';
import { integrationMessages as m } from './messages.js';
import css from '../enable-banking/view.module.css';
type Source = {
  key: string;
  name: string;
  kind: 'bank' | 'crypto';
  id: string;
  account?: string | null;
  currency?: string;
  incomplete?: boolean;
  failed?: boolean;
};
export function IntegrationJournal({
  space,
  onSaved,
}: {
  space: Space;
  onSaved: () => Promise<void>;
}) {
  const f = useIntl().formatMessage,
    bank = useBankReview(space.id),
    cryptoEnabled = usePluginEnabled('crypto');
  const [params, setParams] = useSearchParams(),
    [pending, setPending] = useState(false),
    [source, setSource] = useState<Source>();
  const lastRequested = useRef<string | null | undefined>(undefined);
  const crypto = useQuery({
    queryKey: spaceQueryKey(space.id, 'crypto-review-sources'),
    enabled: cryptoEnabled,
    queryFn: async ({ signal }) => {
      const rows: ListCryptoConnections200ItemsItem[] = [];
      let cursor: string | undefined;
      do {
        const r = await listCryptoConnections(space.id, cursor ? { cursor } : {}, { signal });
        if (r.status !== 200) throw new Error('connections_unavailable');
        rows.push(...r.data.items);
        cursor = r.data.next_cursor ?? undefined;
      } while (cursor);
      return rows;
    },
  });
  const sources: Source[] = [
    ...(bank.data ?? []).map((s) => ({
      key: 'bank:' + s.id,
      name: f(workflowMessages.sourceCount, {
        name: s.account_name ?? s.name,
        count: s.pending_count,
      }),
      kind: 'bank' as const,
      id: s.id,
      account: s.account_id,
      currency: s.currency,
      incomplete: s.history_incomplete,
      failed: s.sync_failed,
    })),
    ...(cryptoEnabled ? (crypto.data ?? []) : []).map((c) => ({
      key: 'crypto:' + c.id,
      name: c.name,
      kind: 'crypto' as const,
      id: c.id,
    })),
  ];
  useEffect(() => {
    if (pending) return;
    const requested = params.get('source');
    const navigated = lastRequested.current !== requested;
    lastRequested.current = requested;
    const selected = requested
      ? sources.find((s) => s.key === requested)
      : ((!navigated ? sources.find((s) => s.key === source?.key) : undefined) ?? sources[0]);
    if (selected?.key !== source?.key) setSource(selected);
  }, [source, sources, params, pending]);
  // A draft stays mounted until cleared. Ordinary refetches cannot retain a
  // removed/disabled source, and explicit URL navigation selects the requested one.
  const current = sources.find((s) => s.key === source?.key) ?? (pending ? source : undefined);
  function choose(key: string) {
    if (pending) return;
    const next = sources.find((s) => s.key === key);
    if (!next) return;
    setSource(next);
    const query = new URLSearchParams(params);
    query.set('source', key);
    query.set('review', 'all');
    setParams(query);
  }
  return (
    <section className={css['workspace']}>
      {bank.isError ? <FormAlert message={problemMessage(problemCodeOf(bank.error))} /> : null}
      {cryptoEnabled && crypto.isError ? (
        <FormAlert message={problemMessage(problemCodeOf(crypto.error))} />
      ) : null}
      <SearchableSelect
        name="integration-review-source"
        label={f(m.source)}
        value={current?.key ?? ''}
        options={sources.map((s) => ({ id: s.key, name: s.name }))}
        disabled={pending}
        onChange={choose}
      />
      {!current ? (
        <p>
          {f(m.empty)} <Link to="/settings/integrations">{f(m.title)}</Link>
        </p>
      ) : current.kind === 'bank' ? (
        <PluginBoundary id="enable-banking">
          {current.incomplete ? <p role="status">{f(workflowMessages.incomplete)}</p> : null}
          {current.failed ? <p role="status">{f(workflowMessages.failed)}</p> : null}
          {current.account ? (
            <BankHistory
              key={current.key}
              spaceId={space.id}
              sourceId={current.id}
              currency={current.currency!}
              targetId={current.account}
              onPendingChange={setPending}
              onSaved={async () => {
                await bank.refetch();
                await onSaved();
              }}
            />
          ) : (
            <p>
              {f(workflowMessages.unmapped)} <Link to="/settings/integrations">{f(m.title)}</Link>
            </p>
          )}
        </PluginBoundary>
      ) : (
        <PluginBoundary id="crypto">
          <CryptoReviewJournal
            key={current.key}
            space={space}
            connectionId={current.id}
            onPendingChange={setPending}
            onSaved={onSaved}
          />
        </PluginBoundary>
      )}
    </section>
  );
}
