import { DateInput } from '../../routes/date-input.js';
import { CryptoSenderLookup } from './sender-view.js';
import { CryptoSourceSettings } from './settings.js';
import { integrationMessages } from '../integrations/messages.js';
import { useNavigationGuard } from '../../routes/navigation-guard.js';
import { workflowMessages } from '../enable-banking/review-summary.js';
import { Fragment, useEffect, useRef, useState, type FormEvent } from 'react';
import { useIntl } from 'react-intl';
import { Link, useSearchParams } from 'react-router';
import {
  createCryptoConnection,
  listCryptoConnections,
  revokeCryptoConnection,
  readCryptoPortfolio,
  syncCryptoConnection,
  listCryptoTransactions,
  readCryptoPriceHistory,
  type Space,
  type ListCryptoConnections200ItemsItem,
  type ReadCryptoPortfolio200,
  type ListCryptoTransactions200,
  type ReadCryptoPriceHistory200,
} from '../../api/generated/valtally.js';
import { problemMessage } from '../../auth/problems.js';
import { problemCodeOf } from '../../auth/session.js';
import { FormAlert } from '../../routes/credential-form.js';
import { SignedInPanel } from '../../routes/signed-in.js';
import { PageHeading } from '../../routes/page-heading.js';
import { WorkspaceNavigation } from '../../routes/workspace-navigation.js';
import { SearchableSelect } from '../../routes/searchable-select.js';
import { formatExactDecimal } from '../../i18n/money.js';
import { cryptoMessages as m } from './messages.js';
import styles from '../../styles/form.module.css';
import css from './view.module.css';

const networks = [
  ['eip155:1', 'Ethereum'],
  ['eip155:8453', 'Base'],
  ['eip155:42161', 'Arbitrum'],
  ['eip155:10', 'Optimism'],
  ['eip155:56', 'BNB Smart Chain'],
  ['eip155:137', 'Polygon'],
  ['eip155:43114', 'Avalanche'],
  ['eip155:250', 'Fantom'],
  ['eip155:100', 'Gnosis'],
  ['eip155:42220', 'Celo'],
  ['eip155:59144', 'Linea'],
  ['eip155:534352', 'Scroll'],
  ['eip155:324', 'zkSync Era'],
  ['eip155:81457', 'Blast'],
  ['eip155:146', 'Sonic'],
  ['eip155:5000', 'Mantle'],
  ['eip155:167000', 'Taiko'],
  ['eip155:34443', 'Mode'],
  ['eip155:1101', 'Polygon zkEVM'],
  ['eip155:7777777', 'Zora'],
] as const;
type SyncMode = 'initial' | 'incremental' | 'rescan';

export function CryptoConnectionsRoute({
  space,
  embedded = false,
}: {
  readonly space: Space;
  readonly embedded?: boolean;
}) {
  const intl = useIntl(),
    f = intl.formatMessage;
  const [params] = useSearchParams();
  const requestedConnection = params.get('connection');
  const requestedHistory = params.get('focus') === 'history';
  const scrolledToSource = useRef(false);
  const [connections, setConnections] = useState<ListCryptoConnections200ItemsItem[]>([]);
  const [portfolio, setPortfolio] = useState<ReadCryptoPortfolio200 | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false),
    [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(),
    [notice, setNotice] = useState('');
  const [replaceId, setReplaceId] = useState(''),
    [sameAccount, setSameAccount] = useState(false);
  const [name, setName] = useState(''),
    [address, setAddress] = useState(''),
    [key, setKey] = useState('');
  const [provider, setProvider] = useState<'debank' | 'ccxt'>('debank'),
    [chain, setChain] = useState('eip155:1');
  const [exchange, setExchange] = useState('kraken'),
    [secret, setSecret] = useState(''),
    [exchangePassword, setExchangePassword] = useState('');
  const [confirm, setConfirm] = useState<{ id: string; kind: 'erase' | 'rescan' } | null>(null);
  const [selected, setSelected] = useState<string | null>(requestedConnection),
    [history, setHistory] = useState<ListCryptoTransactions200 | null>(null);
  const [expandedHistory, setExpandedHistory] = useState<{
    scope: string;
    id: string;
    revision: number;
    mode: 'details' | 'review';
  } | null>(null);
  const [priceAsset, setPriceAsset] = useState(''),
    [prices, setPrices] = useState<ReadCryptoPriceHistory200 | null>(null);
  const [from, setFrom] = useState(() =>
    new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10),
  );
  const [historyFrom, setHistoryFrom] = useState(''),
    [historyTo, setHistoryTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [to, setTo] = useState(() => new Date().toISOString().slice(0, 10));
  const generation = useRef(0),
    selection = useRef(0),
    historyRequest = useRef(0),
    gate = useRef(false),
    mutationKey = useRef<string | null>(null);
  useNavigationGuard(busy || !!key || !!secret || !!exchangePassword);
  const usd = (value: string | null) =>
    value === null ? f(m.unknown) : f(m.usd, { value: formatExactDecimal(value, intl.locale) });
  const quantity = (value: string) => formatExactDecimal(value, intl.locale);
  const instant = (value: string) =>
    intl.formatDate(value, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: space.timezone,
    });
  const current = portfolio?.connections.find((row) => row.connection.id === selected);
  const snapshot = current?.snapshot;
  const label = (id: string) =>
    snapshot?.assets.find((asset) => asset.id === id)?.symbol ??
    snapshot?.assets.find((asset) => asset.id === id)?.name ??
    (id.includes('/asset:') ? decodeURIComponent(id.slice(id.indexOf('/asset:') + 7)) : id);
  function warning(code: string) {
    if (code === 'ccxt_kucoin_classic_accounts_only') return f(m.kucoinCoverage);
    if (code === 'market_data_unavailable') return f(m.marketWarning);
    if (
      code === 'ccxt_margin_futures_earn_p2p_excluded' ||
      code === 'ccxt_kraken_earn_balance_excluded'
    )
      return f(m.spotWarning);
    if (code === 'ccxt_assets_exchange_scoped') return f(m.identityWarning);
    if (code.includes('history') || code.endsWith('_unsupported')) return f(m.historyWarning);
    return f(m.genericWarning);
  }
  async function load(version: number, after?: string) {
    const result = await listCryptoConnections(space.id, after ? { cursor: after } : {});
    if (generation.current !== version) return;
    if (result.status === 200) {
      setConnections((old) => (after ? [...old, ...result.data.items] : result.data.items));
      setCursor(result.data.next_cursor);
      setLoaded(true);
      return result.data;
    }
    return undefined;
  }
  async function cached(version: number) {
    const result = await readCryptoPortfolio(space.id);
    if (generation.current === version && result.status === 200) setPortfolio(result.data);
    return result.status === 200 ? result.data : null;
  }
  async function action(work: (version: number) => Promise<void>) {
    if (gate.current) return;
    const version = generation.current;
    gate.current = true;
    setBusy(true);
    setError(undefined);
    setNotice('');
    try {
      await work(version);
    } catch (failure) {
      if (generation.current === version) setError(failure);
    } finally {
      if (generation.current === version) {
        gate.current = false;
        setBusy(false);
      }
    }
  }
  useEffect(() => {
    const version = ++generation.current;
    gate.current = false;
    setBusy(false);
    setConnections([]);
    setPortfolio(null);
    setLoaded(false);
    setCursor(null);
    setSelected(requestedConnection);
    scrolledToSource.current = false;
    setHistory(null);
    setPrices(null);
    setConfirm(null);
    setError(undefined);
    setNotice('');
    setKey('');
    setSecret('');
    setExchangePassword('');
    mutationKey.current = null;
    void action(async (v) => {
      let page = await load(v);
      while (
        requestedConnection &&
        page?.next_cursor &&
        !page.items.some((item) => item.id === requestedConnection)
      ) {
        page = await load(v, page.next_cursor);
      }
      const data = await cached(v);
      // One bounded refresh per stale configured wallet on open; no timer or polling.
      for (const row of data?.connections ?? []) {
        if (generation.current !== v) return;
        if (!row.stale || !row.snapshot || row.connection.revoked_at) continue;
        try {
          await syncCryptoConnection(space.id, row.connection.id, {
            mode: row.checkpoint.watermark ? 'incremental' : 'initial',
            refresh_if_stale: true,
          });
        } catch (failure) {
          if (generation.current === v) setError(failure);
        }
      }
      if (
        generation.current === v &&
        data?.connections.some((row) => row.stale && row.snapshot && !row.connection.revoked_at)
      )
        await cached(v);
    });
    return () => {
      if (generation.current === version) generation.current++;
    };
  }, [space.id, requestedConnection, requestedHistory]);
  useEffect(() => {
    const version = generation.current,
      selectedVersion = ++selection.current,
      request = ++historyRequest.current;
    setHistory(null);
    setPrices(null);
    setPriceAsset('');
    if (!selected) return;
    void listCryptoTransactions(space.id, selected)
      .then((result) => {
        if (
          generation.current === version &&
          selection.current === selectedVersion &&
          historyRequest.current === request &&
          result.status === 200
        )
          setHistory(result.data);
      })
      .catch((failure) => {
        if (
          generation.current === version &&
          selection.current === selectedVersion &&
          historyRequest.current === request
        )
          setError(failure);
      });
  }, [selected, space.id]);
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (replaceId && !sameAccount) return;
    void action(async (version) => {
      if (generation.current !== version) return;
      const result = await createCryptoConnection(
        space.id,
        {
          provider,
          kind: provider === 'debank' ? 'blockchain' : 'exchange',
          chain: provider === 'debank' ? chain : `exchange:${exchange}`,
          exchange: provider === 'ccxt' ? exchange : null,
          name,
          address: provider === 'debank' ? address : null,
          ...(replaceId
            ? { replace_connection_id: replaceId, same_account_confirmed: true as const }
            : {}),
          credentials:
            provider === 'debank'
              ? { access_key: key }
              : {
                  api_key: key,
                  secret,
                  ...(exchangePassword ? { password: exchangePassword } : {}),
                },
        },
        { 'idempotency-key': mutationKey.current ?? (mutationKey.current = crypto.randomUUID()) },
      );
      if (generation.current === version && result.status === 201) {
        setReplaceId('');
        setSameAccount(false);
        setKey('');
        setSecret('');
        setExchangePassword('');
        setName('');
        setAddress('');
        mutationKey.current = null;
        setNotice(f(m.saved));
        await load(version);
        await cached(version);
        if (generation.current === version) setSelected(result.data.id);
      }
    });
  }
  async function sync(
    version: number,
    id: string,
    mode: SyncMode,
    range?: { history_from: string; history_to: string },
  ) {
    const selectedVersion = selection.current,
      request = selected === id ? ++historyRequest.current : historyRequest.current;
    const result = await syncCryptoConnection(space.id, id, { mode, ...range });
    if (generation.current !== version) return;
    if (result.status === 200)
      setNotice(
        f(m.progress, {
          status: result.data.status,
          pages: result.data.pages,
          inserted: result.data.inserted,
          revised: result.data.revised,
        }),
      );
    await cached(version);
    if (
      generation.current === version &&
      selected === id &&
      selection.current === selectedVersion
    ) {
      const historyResult = await listCryptoTransactions(space.id, id);
      if (
        generation.current === version &&
        selection.current === selectedVersion &&
        historyRequest.current === request &&
        historyResult.status === 200
      )
        setHistory(historyResult.data);
    }
  }
  const amounts = (values: readonly { asset_id: string; amount: string }[]) =>
    values.length ? (
      values.map((value, index) => (
        <li key={`${value.asset_id}:${index}`}>
          <bdi>{label(value.asset_id)}</bdi> {quantity(value.amount)}
        </li>
      ))
    ) : (
      <li>{f(m.none)}</li>
    );
  const content = (
    <>
      {embedded ? (
        <>
          <h2>{f(m.title)}</h2>
          <p>{f(m.hint)}</p>
        </>
      ) : (
        <PageHeading title={f(m.title)} description={f(m.hint)} />
      )}
      {error ? <FormAlert message={problemMessage(problemCodeOf(error))} /> : null}
      {notice ? <p role="status">{notice}</p> : null}
      <section className={styles['settingsCard']}>
        <h2>{f(m.add)}</h2>
        <p>{f(m.publicOnly)}</p>
        <form
          onSubmit={save}
          className={styles['form']}
          onChange={() => {
            mutationKey.current = null;
          }}
        >
          <label className={styles['field']}>
            {f(integrationMessages.connectionMode)}
            <select
              value={replaceId}
              disabled={busy}
              onChange={(event) => {
                const id = event.target.value,
                  row = connections.find((c) => c.id === id);
                setReplaceId(id);
                setSameAccount(false);
                setKey('');
                setSecret('');
                setExchangePassword('');
                if (row) {
                  setProvider(row.provider);
                  setChain(row.chain);
                  setExchange(row.exchange ?? 'kraken');
                  setAddress(row.address ?? '');
                  setName(row.name);
                }
              }}
            >
              <option value="">{f(m.add)}</option>
              {connections.map((row) => (
                <option key={row.id} value={row.id}>
                  {f(integrationMessages.replaceKeys, { name: row.name })}
                </option>
              ))}
            </select>
          </label>
          {replaceId ? (
            <label>
              <input
                type="checkbox"
                checked={sameAccount}
                disabled={busy}
                onChange={(event) => setSameAccount(event.target.checked)}
              />
              {f(integrationMessages.sameAccount)}
            </label>
          ) : null}
          <label className={styles['field']}>
            {f(m.name)}
            <input
              required
              maxLength={80}
              value={name}
              disabled={busy}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className={styles['field']}>
            {f(m.provider)}
            <select
              value={provider}
              disabled={busy || !!replaceId}
              onChange={(event) => {
                setProvider(event.target.value as 'debank' | 'ccxt');
                setKey('');
                setSecret('');
                setExchangePassword('');
              }}
            >
              <option value="debank">{f(m.debank)}</option>
              <option value="ccxt">{f(m.ccxt)}</option>
            </select>
          </label>
          {provider === 'debank' ? (
            <>
              <a href="https://cloud.debank.com/" target="_blank" rel="noreferrer">
                {f(m.setup)}
              </a>
              <SearchableSelect
                name="crypto-chain"
                label={f(m.chain)}
                value={chain}
                options={networks.map(([id, network]) => ({ id, name: network }))}
                disabled={busy || !!replaceId}
                onChange={setChain}
              />
              <p>
                {f(m.chainHint)}&#32;
                <a
                  href="https://docs.cloud.debank.com/en/readme/api-pro-reference/chain"
                  target="_blank"
                  rel="noreferrer"
                >
                  {f(m.supportedChains)}
                </a>
              </p>
              <label className={styles['field']}>
                {f(m.address)}
                <input
                  required
                  pattern="0x[0-9a-fA-F]{40}"
                  maxLength={42}
                  spellCheck={false}
                  value={address}
                  disabled={busy || !!replaceId}
                  onChange={(event) => setAddress(event.target.value)}
                />
              </label>
            </>
          ) : (
            <>
              <label className={styles['field']}>
                {f(m.exchange)}
                <select
                  value={exchange}
                  disabled={busy || !!replaceId}
                  onChange={(event) => setExchange(event.target.value)}
                >
                  {['kraken', 'binance', 'coinbase', 'okx', 'bybit', 'kucoin'].map((id) => (
                    <option value={id} key={id}>
                      {id}
                    </option>
                  ))}
                </select>
              </label>
              <p>{f(m.exchangeHint)}</p>
            </>
          )}
          <label className={styles['field']}>
            {provider === 'debank' ? f(m.key) : f(m.apiKey)}
            <input
              required
              type="password"
              autoComplete="off"
              maxLength={512}
              value={key}
              disabled={busy}
              onChange={(event) => setKey(event.target.value)}
            />
          </label>
          {provider === 'ccxt' ? (
            <>
              <label className={styles['field']}>
                {f(m.secret)}
                <input
                  required
                  type="password"
                  autoComplete="off"
                  maxLength={512}
                  value={secret}
                  disabled={busy}
                  onChange={(event) => setSecret(event.target.value)}
                />
              </label>
              <label className={styles['field']}>
                {f(m.exchangePassword)}
                <input
                  type="password"
                  autoComplete="off"
                  maxLength={512}
                  value={exchangePassword}
                  disabled={busy}
                  onChange={(event) => setExchangePassword(event.target.value)}
                />
              </label>
            </>
          ) : null}
          <button type="submit" disabled={busy || (!!replaceId && !sameAccount)}>
            {f(m.save)}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setReplaceId('');
              setSameAccount(false);
              setKey('');
              setSecret('');
              setExchangePassword('');
              mutationKey.current = null;
            }}
          >
            {f(integrationMessages.cancelKeys)}
          </button>
        </form>
      </section>
      <section className={styles['settingsCard']} aria-busy={busy}>
        <h2>{f(m.connections)}</h2>
        <p>{f(m.credits)}</p>
        {!loaded ? (
          <p role="status">{f(m.loading)}</p>
        ) : !connections.length ? (
          <p>{f(m.empty)}</p>
        ) : null}
        {connections.map((connection) => {
          const row = portfolio?.connections.find((value) => value.connection.id === connection.id);
          return (
            <article
              key={connection.id}
              className={css['connection']}
              id={'crypto-source-' + connection.id}
              ref={(node) => {
                if (
                  node &&
                  !requestedHistory &&
                  connection.id === requestedConnection &&
                  !scrolledToSource.current
                ) {
                  scrolledToSource.current = true;
                  node.scrollIntoView({ block: 'start' });
                }
              }}
            >
              <h3>
                <bdi>{connection.name}</bdi>
              </h3>
              <p>
                {f(m.connectionHeading, {
                  address: connection.address ?? connection.exchange,
                  network: connection.chain,
                  addressLabel: (chunks) => (
                    <bdi className={connection.address ? css['address'] : undefined}>{chunks}</bdi>
                  ),
                  networkLabel: (chunks) => <bdi>{chunks}</bdi>,
                })}
              </p>
              {connection.revoked_at ? (
                <p>{f(m.revoked)}</p>
              ) : (
                <>
                  <CryptoSourceSettings
                    spaceId={space.id}
                    connectionId={connection.id}
                    initiallyOpen={connection.id === requestedConnection && !requestedHistory}
                    requestedAsset={
                      connection.id === requestedConnection
                        ? (params.get('asset') ?? undefined)
                        : undefined
                    }
                  />
                  <p>{f(m.connectionStatus, { status: row?.status ?? 'new' })}</p>
                  {row?.synced_at ? <p>{f(m.fetched, { time: instant(row.synced_at) })}</p> : null}
                  {row?.next_due ? <p>{f(m.nextDue, { time: instant(row.next_due) })}</p> : null}
                  {row?.checkpoint.pending ? <p>{f(m.partial)}</p> : null}
                  {row?.checkpoint.range && row.checkpoint.since && row.checkpoint.until ? (
                    <p>
                      {f(m.rangeCheckpoint, {
                        from: instant(row.checkpoint.since),
                        to: instant(row.checkpoint.until),
                      })}
                    </p>
                  ) : null}
                  {row?.checkpoint.coverage_limited || row?.checkpoint.range_coverage_limited ? (
                    <p>{f(m.historyWarning)}</p>
                  ) : null}
                  {row?.error ? <FormAlert message={problemMessage(row.error)} /> : null}
                  <div className={css['actions']}>
                    <button
                      disabled={busy}
                      aria-pressed={selected === connection.id}
                      onClick={() => setSelected(connection.id)}
                    >
                      {f(m.view)}
                    </button>
                    <button
                      disabled={busy}
                      onClick={() =>
                        void action((v) =>
                          sync(
                            v,
                            connection.id,
                            row?.checkpoint.watermark ? 'incremental' : 'initial',
                          ),
                        )
                      }
                    >
                      {f(m.refresh)}
                    </button>
                    {row?.checkpoint.pending ? (
                      <button
                        id={'crypto-history-' + connection.id}
                        ref={(node) => {
                          if (
                            node &&
                            requestedHistory &&
                            connection.id === requestedConnection &&
                            !scrolledToSource.current
                          ) {
                            scrolledToSource.current = true;
                            node.scrollIntoView({ block: 'center' });
                          }
                        }}
                        disabled={busy}
                        onClick={() =>
                          void action((v) =>
                            sync(
                              v,
                              connection.id,
                              row.checkpoint.mode ?? 'initial',
                              row.checkpoint.range && row.checkpoint.since && row.checkpoint.until
                                ? {
                                    history_from: row.checkpoint.since,
                                    history_to: row.checkpoint.until,
                                  }
                                : undefined,
                            ),
                          )
                        }
                      >
                        {f(m.continue)}
                      </button>
                    ) : null}
                    <button
                      disabled={busy}
                      onClick={() => setConfirm({ id: connection.id, kind: 'rescan' })}
                    >
                      {f(m.rescan)}
                    </button>
                    <button
                      disabled={busy}
                      onClick={() => setConfirm({ id: connection.id, kind: 'erase' })}
                    >
                      {f(m.erase)}
                    </button>
                  </div>
                  {confirm?.id === connection.id ? (
                    <div role="group" aria-label={f(m.confirmTitle)}>
                      <p>{f(confirm.kind === 'erase' ? m.confirm : m.rescanConfirm)}</p>
                      <div className={css['actions']}>
                        <button
                          disabled={busy}
                          onClick={() =>
                            void action(async (v) => {
                              if (confirm.kind === 'rescan') await sync(v, connection.id, 'rescan');
                              else {
                                if (generation.current !== v) return;
                                await revokeCryptoConnection(space.id, connection.id);
                                if (generation.current !== v) return;
                                setNotice(f(m.erased));
                                await load(v);
                                await cached(v);
                              }
                              if (generation.current === v) setConfirm(null);
                            })
                          }
                        >
                          {f(confirm.kind === 'erase' ? m.confirmErase : m.confirmRescan)}
                        </button>
                        <button disabled={busy} onClick={() => setConfirm(null)}>
                          {f(m.cancel)}
                        </button>
                      </div>
                    </div>
                  ) : null}
                </>
              )}
            </article>
          );
        })}
        {cursor ? (
          <button
            disabled={busy}
            onClick={() =>
              void action(async (v) => {
                await load(v, cursor);
              })
            }
          >
            {f(m.more)}
          </button>
        ) : null}
      </section>
      <section className={styles['settingsCard']}>
        <h2>{f(m.portfolio)}</h2>
        <p>{f(m.scope)}</p>
        {(portfolio?.connections ?? [])
          .filter((row) => row.snapshot)
          .map((row) => (
            <div key={row.connection.id} className={css['connection']}>
              <strong>
                <bdi>{row.connection.name}</bdi>
              </strong>
              <p>{f(m.total, { value: usd(row.snapshot!.total_usd) })}</p>
            </div>
          ))}
        <h3>{f(m.aggregateBalances)}</h3>
        <div
          className={css['table']}
          role="region"
          tabIndex={0}
          aria-label={f(m.aggregateBalances)}
        >
          <table>
            <thead>
              <tr>
                <th>{f(m.wallet)}</th>
                <th>{f(m.token)}</th>
                <th>{f(m.amount)}</th>
                <th>{f(m.price)}</th>
              </tr>
            </thead>
            <tbody>
              {(portfolio?.connections ?? []).flatMap((row) =>
                (row.snapshot?.balances ?? []).map((balance) => {
                  const asset = row.snapshot!.assets.find((value) => value.id === balance.asset_id);
                  const price = row.snapshot!.prices.find(
                    (value) => value.asset_id === balance.asset_id,
                  );
                  return (
                    <tr key={`${row.connection.id}:${balance.asset_id}`}>
                      <td>
                        <bdi>{row.connection.name}</bdi>
                      </td>
                      <td>
                        <bdi>{asset?.symbol ?? asset?.name ?? balance.asset_id}</bdi>
                        <small>
                          <bdi>{row.connection.chain}</bdi>
                        </small>
                      </td>
                      <td>{quantity(balance.total)}</td>
                      <td>
                        {price ? (
                          <>
                            {usd(price.price)}
                            <small>
                              {f(m.priceSource, {
                                provider: price.provider,
                                time: instant(price.observed_at),
                              })}
                            </small>
                          </>
                        ) : (
                          f(m.unknown)
                        )}
                      </td>
                    </tr>
                  );
                }),
              )}
            </tbody>
          </table>
        </div>
        {portfolio?.connections.some((row) =>
          row.snapshot?.prices.some((price) => price.provider === 'coingecko'),
        ) || prices?.items.some((price) => price.provider === 'coingecko') ? (
          <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">
            {f(m.attribution)}
          </a>
        ) : null}
        {portfolio?.warnings.length ? (
          <ul>
            {[...new Set(portfolio.warnings.map(warning))].map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        ) : null}
        {current ? (
          <>
            <h3>
              <bdi>{current.connection.name}</bdi>
            </h3>
            {snapshot ? (
              <>
                <p>{f(m.fetched, { time: instant(snapshot.observed_at) })}</p>
                {snapshot.warnings.length ? (
                  <ul>
                    {[...new Set(snapshot.warnings.map(warning))].map((text) => (
                      <li key={text}>{text}</li>
                    ))}
                  </ul>
                ) : null}
                <h3>{f(m.tokens)}</h3>
                {snapshot.balances.length === 0 ? <p>{f(m.noBalances)}</p> : null}
                <div className={css['table']} role="region" tabIndex={0} aria-label={f(m.tokens)}>
                  <table>
                    <thead>
                      <tr>
                        <th>{f(m.token)}</th>
                        <th>{f(m.amount)}</th>
                        <th>{f(m.available)}</th>
                        <th>{f(m.locked)}</th>
                        <th>{f(m.price)}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {snapshot.balances.map((balance) => {
                        const price = snapshot.prices.find(
                          (value) => value.asset_id === balance.asset_id,
                        );
                        return (
                          <tr key={balance.asset_id}>
                            <td>
                              {snapshot.assets
                                .find((asset) => asset.id === balance.asset_id)
                                ?.logo_url?.match(
                                  /^https:\/\/(?:assets|coin-images)\.coingecko\.com\//,
                                ) ? (
                                <img
                                  className={css['logo']}
                                  src={
                                    snapshot.assets.find((asset) => asset.id === balance.asset_id)!
                                      .logo_url!
                                  }
                                  alt=""
                                  loading="lazy"
                                  referrerPolicy="no-referrer"
                                />
                              ) : null}
                              <bdi>{label(balance.asset_id)}</bdi>
                              <small>
                                <bdi className={css['address']}>{balance.asset_id}</bdi>
                              </small>
                            </td>
                            <td>{quantity(balance.total)}</td>
                            <td>
                              {balance.available === null
                                ? f(m.unknown)
                                : quantity(balance.available)}
                            </td>
                            <td>
                              {balance.locked === null ? f(m.unknown) : quantity(balance.locked)}
                            </td>
                            <td>
                              {price ? (
                                <>
                                  {usd(price.price)}
                                  <small>
                                    {f(m.priceSource, {
                                      provider: price.provider,
                                      time: instant(price.observed_at),
                                    })}
                                  </small>
                                </>
                              ) : (
                                f(m.unknown)
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <h3>{f(m.positions)}</h3>
                {snapshot.positions.length ? (
                  snapshot.positions.map((position) => (
                    <article key={position.id} className={css['connection']}>
                      <h4>
                        {f(m.positionHeading, {
                          protocol: position.protocol_name ?? position.protocol_id,
                          position: position.name,
                          protocolLabel: (chunks) => <bdi>{chunks}</bdi>,
                          positionLabel: (chunks) => <bdi>{chunks}</bdi>,
                        })}
                      </h4>
                      <p>{f(m.net, { value: usd(position.net_usd) })}</p>
                      <h5>{f(m.assets)}</h5>
                      <ul>{amounts(position.assets)}</ul>
                      <h5>{f(m.debt)}</h5>
                      <ul>{amounts(position.debts)}</ul>
                      <h5>{f(m.rewards)}</h5>
                      <ul>
                        {position.rewards.length ? (
                          position.rewards.map((reward, index) => (
                            <li key={index}>
                              {f(m.rewardSummary, {
                                asset: label(reward.asset_id),
                                assetLabel: (chunks) => <bdi>{chunks}</bdi>,
                                amount: quantity(reward.amount),
                                state: f(m.rewardState, { claimed: String(reward.claimed) }),
                              })}
                            </li>
                          ))
                        ) : (
                          <li>{f(m.none)}</li>
                        )}
                      </ul>
                      {position.updated_at ? (
                        <p>{f(m.updated, { time: instant(position.updated_at) })}</p>
                      ) : null}
                      {position.unsupported_details.length ? <p>{f(m.genericWarning)}</p> : null}
                    </article>
                  ))
                ) : (
                  <p>{f(m.none)}</p>
                )}
                <h3>{f(m.priceHistory)}</h3>
                <form
                  className={css['actions']}
                  onSubmit={(event) => {
                    event.preventDefault();
                    const selectedVersion = selection.current;
                    void action(async (v) => {
                      const result = await readCryptoPriceHistory(space.id, current.connection.id, {
                        asset_id: priceAsset,
                        from: `${from}T00:00:00.000Z`,
                        to: `${to}T00:00:00.000Z`,
                      });
                      if (
                        generation.current === v &&
                        selection.current === selectedVersion &&
                        result.status === 200
                      )
                        setPrices(result.data);
                    });
                  }}
                >
                  <SearchableSelect
                    name="crypto-price-asset"
                    label={f(m.token)}
                    value={priceAsset}
                    options={snapshot.assets.map((asset) => ({
                      id: asset.id,
                      name: asset.symbol ?? asset.name ?? asset.id,
                    }))}
                    emptyLabel={f(m.chooseAsset)}
                    disabled={busy}
                    onChange={(id) => {
                      setPriceAsset(id);
                      setPrices(null);
                    }}
                  />
                  <DateInput
                    label={f(m.from)}
                    required
                    type="date"
                    value={from}
                    disabled={busy}
                    onChange={(event) => setFrom(event.target.value)}
                  />
                  <DateInput
                    label={f(m.to)}
                    required
                    type="date"
                    value={to}
                    disabled={busy}
                    onChange={(event) => setTo(event.target.value)}
                  />
                  <button disabled={busy || !priceAsset}>{f(m.loadPrices)}</button>
                </form>
                <p>{f(m.priceRange)}</p>
                {prices ? (
                  <>
                    <div
                      className={css['table']}
                      role="region"
                      tabIndex={0}
                      aria-label={f(m.priceHistory)}
                    >
                      <table>
                        <thead>
                          <tr>
                            <th>{f(m.date)}</th>
                            <th>{f(m.price)}</th>
                            <th>{f(m.marketCap)}</th>
                            <th>{f(m.volume)}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {prices.items.map((point) => (
                            <tr key={`${point.asset_id}:${point.observed_at}:${point.provider}`}>
                              <td>
                                {instant(point.observed_at)}
                                <small>
                                  <bdi>{point.provider}</bdi>
                                </small>
                              </td>
                              <td>{usd(point.price)}</td>
                              <td>{usd(point.market_cap)}</td>
                              <td>{usd(point.volume_24h)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {!prices.items.length ? <p>{f(m.none)}</p> : null}
                    {prices.warnings.length ? <p>{f(m.marketWarning)}</p> : null}
                  </>
                ) : null}
              </>
            ) : (
              <p>{f(m.noSnapshot)}</p>
            )}
            <h3
              id={
                current.checkpoint.pending ? undefined : 'crypto-history-' + current.connection.id
              }
              ref={(node) => {
                if (
                  node &&
                  requestedHistory &&
                  !current.checkpoint.pending &&
                  current.connection.id === requestedConnection &&
                  !scrolledToSource.current
                ) {
                  scrolledToSource.current = true;
                  node.scrollIntoView({ block: 'start' });
                }
              }}
            >
              {f(m.history)}
            </h3>
            <form
              className={css['actions']}
              onSubmit={(event) => {
                event.preventDefault();
                const start = Date.parse(`${historyFrom}T00:00:00.000Z`),
                  end = Math.min(Date.parse(`${historyTo}T23:59:59.999Z`), Date.now());
                if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return;
                void action((v) =>
                  sync(v, current.connection.id, 'rescan', {
                    history_from: new Date(start).toISOString(),
                    history_to: new Date(end).toISOString(),
                  }),
                );
              }}
            >
              <DateInput
                label={f(m.historyFrom)}
                required
                type="date"
                value={historyFrom}
                max={historyTo}
                disabled={busy}
                onChange={(event) => setHistoryFrom(event.target.value)}
              />
              <DateInput
                label={f(m.historyTo)}
                required
                type="date"
                value={historyTo}
                min={historyFrom}
                max={new Date().toISOString().slice(0, 10)}
                disabled={busy}
                onChange={(event) => setHistoryTo(event.target.value)}
              />
              <button disabled={busy} type="submit">
                {f(m.importRange)}
              </button>
            </form>
            <p>{f(m.rangeHint)}</p>
            {history ? (
              <>
                {!history.items.length ? <p>{f(m.none)}</p> : null}
                {current.connection.exchange === 'kucoin' ? (
                  <>
                    <p>{f(m.senderScope)}</p>
                    <p>{f(m.senderSetup)}</p>
                  </>
                ) : null}
                <div className={css['table']} role="region" tabIndex={0} aria-label={f(m.history)}>
                  <table className={css['historyTable']}>
                    <thead>
                      <tr>
                        <th>{f(m.historyDate)}</th>
                        <th>{f(m.historyType)}</th>
                        <th>{f(m.historyAmount)}</th>
                        <th>{f(m.chain)}</th>
                        <th>{f(m.historyAddresses)}</th>
                        <th>{f(m.historyActions)}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {history.items.map(
                        ({ transaction: tx, revision, changed, sender_lookup }) => {
                          const scope = `${space.id}:${current.connection.id}`,
                            historyVersion = generation.current,
                            selectionVersion = selection.current;
                          const open =
                            expandedHistory?.scope === scope &&
                            expandedHistory.id === tx.id &&
                            expandedHistory.revision === revision;
                          const detailId = `crypto-history-${space.id}-${current.connection.id}-${encodeURIComponent(tx.id)}-${revision}`;
                          const firstTransfer = tx.transfers[0],
                            firstTrade = tx.trades[0];
                          const short = (address: string | null | undefined) =>
                            !address
                              ? f(m.unknown)
                              : address.length > 16
                                ? `${address.slice(0, 6)}…${address.slice(-6)}`
                                : address;
                          function expand(mode: 'details' | 'review') {
                            setExpandedHistory(
                              open && expandedHistory?.mode === mode
                                ? null
                                : { scope, id: tx.id, revision, mode },
                            );
                          }
                          return (
                            <Fragment key={`${scope}:${tx.id}:${revision}`}>
                              <tr>
                                <td data-label={f(m.historyDate)}>{instant(tx.occurred_at)}</td>
                                <td data-label={f(m.historyType)}>
                                  {f(m.transaction, { kind: tx.kind, status: tx.status })}
                                  {changed ? <small>{f(m.changed, { revision })}</small> : null}
                                </td>
                                <td data-label={f(m.historyAmount)}>
                                  {firstTransfer ? (
                                    <>
                                      {f(m.transfer, {
                                        direction: firstTransfer.direction,
                                        amount: quantity(firstTransfer.amount),
                                        asset: label(firstTransfer.asset_id),
                                      })}
                                      {tx.transfers.length > 1 ? (
                                        <small>
                                          {f(m.additionalTransfers, {
                                            count: tx.transfers.length - 1,
                                          })}
                                        </small>
                                      ) : null}
                                    </>
                                  ) : firstTrade ? (
                                    f(m.trade, {
                                      sold: quantity(firstTrade.sold.amount),
                                      soldAsset: label(firstTrade.sold.asset_id),
                                      bought: quantity(firstTrade.bought.amount),
                                      boughtAsset: label(firstTrade.bought.asset_id),
                                    })
                                  ) : (
                                    f(m.unknown)
                                  )}
                                </td>
                                <td data-label={f(m.chain)}>
                                  <bdi>{tx.network ?? tx.chain}</bdi>
                                </td>
                                <td data-label={f(m.historyAddresses)}>
                                  <small>
                                    {f(m.transferFrom, {
                                      address: (
                                        <bdi>
                                          {short(firstTransfer?.from ?? sender_lookup?.sender)}
                                        </bdi>
                                      ),
                                    })}
                                  </small>
                                  <small>
                                    {f(m.transferTo, {
                                      address: <bdi>{short(firstTransfer?.to)}</bdi>,
                                    })}
                                  </small>
                                </td>
                                <td data-label={f(m.historyActions)}>
                                  <div className={css['historyActions']}>
                                    <button
                                      type="button"
                                      disabled={busy}
                                      aria-expanded={open && expandedHistory?.mode === 'details'}
                                      aria-controls={detailId}
                                      onClick={() => expand('details')}
                                    >
                                      {f(m.historyDetails)}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busy}
                                      aria-expanded={open && expandedHistory?.mode === 'review'}
                                      aria-controls={detailId}
                                      onClick={() => expand('review')}
                                    >
                                      {f(m.reviewImport)}
                                    </button>
                                  </div>
                                </td>
                              </tr>
                              {open ? (
                                <tr id={detailId}>
                                  <td colSpan={6}>
                                    <h4>
                                      {f(m.transaction, { kind: tx.kind, status: tx.status })}
                                    </h4>
                                    <p>{instant(tx.occurred_at)}</p>
                                    <p>
                                      <bdi className={css['address']}>
                                        {tx.hash ?? tx.source_id}
                                      </bdi>
                                    </p>
                                    {tx.network ? (
                                      <p>{f(m.sourceNetwork, { network: tx.network })}</p>
                                    ) : null}
                                    {tx.memo ? <p>{f(m.sourceMemo, { memo: tx.memo })}</p> : null}
                                    {tx.internal !== undefined && tx.internal !== null ? (
                                      <p>
                                        {f(m.sourceInternal, { internal: String(tx.internal) })}
                                      </p>
                                    ) : null}
                                    {tx.updated_at ? (
                                      <p>{f(m.sourceUpdated, { time: instant(tx.updated_at) })}</p>
                                    ) : null}
                                    {current.connection.exchange === 'kucoin' ? (
                                      <CryptoSenderLookup
                                        key={`${space.id}:${current.connection.id}:${tx.id}:${revision}`}
                                        spaceId={space.id}
                                        connectionId={current.connection.id}
                                        transactionId={tx.id}
                                        cached={sender_lookup}
                                        onResult={(value) => {
                                          if (
                                            generation.current === historyVersion &&
                                            selection.current === selectionVersion
                                          )
                                            setHistory((old) =>
                                              old
                                                ? {
                                                    ...old,
                                                    items: old.items.map((item) =>
                                                      item.transaction.id === tx.id &&
                                                      item.revision === revision
                                                        ? { ...item, sender_lookup: value }
                                                        : item,
                                                    ),
                                                  }
                                                : old,
                                            );
                                        }}
                                      />
                                    ) : null}
                                    {open && expandedHistory?.mode === 'review' ? (
                                      <Link
                                        to={
                                          '/?view=journal&review=all&source=' +
                                          encodeURIComponent('crypto:' + current.connection.id)
                                        }
                                      >
                                        {f(workflowMessages.journal)}
                                      </Link>
                                    ) : null}
                                    {changed ? <p>{f(m.changed, { revision })}</p> : null}
                                    {tx.transfers.map((transfer, index) => (
                                      <div key={index}>
                                        <p>
                                          {f(m.transfer, {
                                            direction: transfer.direction,
                                            amount: quantity(transfer.amount),
                                            asset: label(transfer.asset_id),
                                          })}
                                        </p>
                                        {transfer.from ? (
                                          <p>
                                            {f(m.transferFrom, {
                                              address: (
                                                <bdi className={css['address']}>
                                                  {transfer.from}
                                                </bdi>
                                              ),
                                            })}
                                          </p>
                                        ) : null}
                                        {transfer.to ? (
                                          <p>
                                            {f(m.transferTo, {
                                              address: (
                                                <bdi className={css['address']}>{transfer.to}</bdi>
                                              ),
                                            })}
                                          </p>
                                        ) : null}
                                      </div>
                                    ))}
                                    {tx.trades.map((trade, index) => (
                                      <p key={index}>
                                        {f(m.trade, {
                                          sold: quantity(trade.sold.amount),
                                          soldAsset: label(trade.sold.asset_id),
                                          bought: quantity(trade.bought.amount),
                                          boughtAsset: label(trade.bought.asset_id),
                                        })}
                                      </p>
                                    ))}
                                    {tx.rewards.length ? (
                                      <>
                                        <h5>{f(m.rewards)}</h5>
                                        <ul>{amounts(tx.rewards)}</ul>
                                      </>
                                    ) : null}
                                    {tx.fees.length ? (
                                      <>
                                        <h5>{f(m.fees)}</h5>
                                        <ul>{amounts(tx.fees)}</ul>
                                      </>
                                    ) : null}
                                  </td>
                                </tr>
                              ) : null}
                            </Fragment>
                          );
                        },
                      )}
                    </tbody>
                  </table>
                </div>
                {history.next_cursor ? (
                  <button
                    disabled={busy}
                    onClick={() => {
                      const selectedVersion = selection.current;
                      void action(async (v) => {
                        const result = await listCryptoTransactions(
                          space.id,
                          current.connection.id,
                          { cursor: history.next_cursor! },
                        );
                        if (
                          generation.current === v &&
                          selection.current === selectedVersion &&
                          result.status === 200
                        )
                          setHistory((old) =>
                            old
                              ? { ...result.data, items: [...old.items, ...result.data.items] }
                              : result.data,
                          );
                      });
                    }}
                  >
                    {f(m.more)}
                  </button>
                ) : null}
              </>
            ) : (
              <p>{f(m.loading)}</p>
            )}
          </>
        ) : (
          <p>{f(m.selectWallet)}</p>
        )}
      </section>
    </>
  );
  return embedded ? (
    content
  ) : (
    <SignedInPanel wide heading="Valtally" navigation={<WorkspaceNavigation active="settings" />}>
      {content}
    </SignedInPanel>
  );
}
