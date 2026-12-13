import { useEffect, useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import { Link } from 'react-router';
import {
  listAccounts,
  readCryptoReviewSettings,
  setCryptoReviewSettings,
  type Account,
  type ReadCryptoReviewSettings200,
} from '../../api/generated/valtally.js';
import { problemCodeOf } from '../../auth/session.js';
import { problemMessage } from '../../auth/problems.js';
import { FormAlert } from '../../routes/credential-form.js';
import { SearchableSelect } from '../../routes/searchable-select.js';
import { useNavigationGuard } from '../../routes/navigation-guard.js';
import { IntegrationAccountField, SyncIntervalField } from '../integrations/settings-fields.js';
import { integrationMessages as m } from '../integrations/messages.js';
import { workflowMessages } from '../enable-banking/review-summary.js';
import css from '../enable-banking/view.module.css';
export function CryptoSourceSettings({
  spaceId,
  connectionId,
  initiallyOpen = false,
  requestedAsset,
}: {
  spaceId: string;
  connectionId: string;
  initiallyOpen?: boolean;
  requestedAsset?: string | undefined;
}) {
  const f = useIntl().formatMessage;
  const [data, setData] = useState<ReadCryptoReviewSettings200>(),
    [accounts, setAccounts] = useState<Account[]>([]),
    [asset, setAsset] = useState(requestedAsset ?? ''),
    [account, setAccount] = useState('');
  const [hours, setHours] = useState('manual'),
    [confirmed, setConfirmed] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>(),
    [notice, setNotice] = useState('');
  const gate = useRef(false);
  const dirty =
    (!!asset && asset !== requestedAsset) ||
    !!account ||
    confirmed ||
    (!!data && hours !== String(data.sync_interval_hours ?? 'manual'));
  useNavigationGuard(busy || dirty);
  async function action(work: () => Promise<unknown>) {
    if (gate.current) return;
    gate.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await work();
    } catch (error) {
      setError(error);
    } finally {
      setBusy(false);
      gate.current = false;
    }
  }
  async function load(cursor?: string) {
    const r = await readCryptoReviewSettings(spaceId, connectionId, cursor ? { cursor } : {});
    if (r.status !== 200) throw new Error('settings_unavailable');
    setData((old) =>
      cursor && old ? { ...r.data, assets: [...old.assets, ...r.data.assets] } : r.data,
    );
    if (!cursor) setHours(String(r.data.sync_interval_hours ?? 'manual'));
    return r.data;
  }
  useEffect(() => {
    void action(async () => {
      let page = await load();
      // Follow bounded source pages until the exact requested asset is available.
      // Selection is only context; account choice and confirmation remain explicit.
      while (
        requestedAsset &&
        !page.assets.some((item) => item.id === requestedAsset) &&
        page.next_cursor
      ) {
        page = await load(page.next_cursor);
      }
      const all: Account[] = [];
      let cursor: string | undefined;
      do {
        const r = await listAccounts(spaceId, {
          state: 'active',
          limit: '200',
          ...(cursor ? { cursor } : {}),
        });
        if (r.status !== 200) throw new Error('accounts_unavailable');
        all.push(...r.data.accounts);
        cursor = r.data.next_cursor ?? undefined;
      } while (cursor);
      setAccounts(all);
    });
  }, [spaceId, connectionId]);
  const source = data?.assets.find((a) => a.id === asset);
  return (
    <details className={css['coverage']} open={initiallyOpen}>
      <summary>{f(m.mappings)}</summary>
      {error ? <FormAlert message={problemMessage(problemCodeOf(error))} /> : null}
      {notice ? <p role="status">{notice}</p> : null}
      {data ? (
        <>
          <form
            className={css['mapping']}
            onSubmit={(event) => {
              event.preventDefault();
              if (source && !source.account_id && (!account || !confirmed)) return;
              void action(async () => {
                await setCryptoReviewSettings(spaceId, connectionId, {
                  expected_version: data.version,
                  sync_interval_hours:
                    hours === 'manual' ? null : (Number(hours) as 6 | 12 | 24 | 168),
                  ...(source && !source.account_id
                    ? {
                        binding: { source_asset_id: source.id, account_id: account },
                        mapping_confirmed: true as const,
                      }
                    : {}),
                });
                setConfirmed(false);
                setAsset('');
                setAccount('');
                await load();
                setNotice(f(m.saved));
              });
            }}
          >
            <SyncIntervalField value={hours} disabled={busy} onChange={setHours} />
            {!data.history_supported ? <p>{f(m.balanceOnly)}</p> : null}
            <SearchableSelect
              name={'crypto-asset-' + connectionId}
              label={f(m.source)}
              value={asset}
              options={data.assets.map((a) => ({
                id: a.id,
                name: `${a.symbol ?? a.id} · ${a.chain}${a.account_name ? ' · ' + a.account_name : ''}`,
              }))}
              disabled={busy}
              onChange={(id) => {
                setAsset(id);
                setAccount(data.assets.find((a) => a.id === id)?.account_id ?? '');
                setConfirmed(false);
              }}
            />
            {source ? (
              <>
                <p>
                  <code>{source.id}</code>
                </p>
                <IntegrationAccountField
                  name={'crypto-binding-' + connectionId}
                  value={account}
                  options={accounts.map((a) => ({
                    id: a.id,
                    name: `${a.name} · ${a.asset_policy.asset.code} · ${a.asset_policy.asset.network ?? ''} · ${a.asset_policy.asset.contract_address ?? ''}`,
                  }))}
                  disabled={busy || !!source.account_id}
                  onChange={(id) => {
                    setAccount(id);
                    setConfirmed(false);
                  }}
                />
                {!source.account_id ? (
                  <label>
                    <input
                      type="checkbox"
                      checked={confirmed}
                      disabled={busy}
                      onChange={(event) => setConfirmed(event.target.checked)}
                    />
                    {f(m.mapping)}
                  </label>
                ) : null}
              </>
            ) : null}
            <button
              type="submit"
              disabled={busy || !!(source && !source.account_id && (!confirmed || !account))}
            >
              {f(m.save)}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setConfirmed(false);
                setAsset('');
                setAccount('');
                setHours(String(data.sync_interval_hours ?? 'manual'));
              }}
            >
              {f(m.clearChoices)}
            </button>
          </form>
          {data.next_cursor ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void action(() => load(data.next_cursor!))}
            >
              {f(m.more)}
            </button>
          ) : null}
          <button type="button" disabled={busy || dirty} onClick={() => void action(() => load())}>
            {f(m.reload)}
          </button>
          <p>{f(workflowMessages.hint)}</p>
          <Link
            to={'/?view=journal&review=all&source=' + encodeURIComponent('crypto:' + connectionId)}
          >
            {f(workflowMessages.journal)}
          </Link>
        </>
      ) : null}
    </details>
  );
}
