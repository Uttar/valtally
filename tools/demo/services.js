import { randomUUID } from 'node:crypto';

export const demoServices = [
  {
    provider: 'bnp-paribas',
    walletKind: 'bank',
    wallet: 'BNP daily banking',
    legacyService: 'Example Community Bank',
    legacyWallet: 'Daily banking',
    account: 'Everyday account',
  },
  {
    provider: 'boursobank',
    walletKind: 'bank',
    wallet: 'BoursoBank emergency fund',
    account: 'Emergency savings',
  },
  {
    provider: 'credit-agricole',
    walletKind: 'bank',
    wallet: 'Previous Crédit Agricole account',
    legacyWallet: 'Previous bank wallet',
    account: 'Previous bank',
  },
  {
    provider: 'revolut',
    walletKind: 'custodial',
    wallet: 'Revolut credit card',
    legacyWallet: 'Credit card wallet',
    account: 'Credit card',
  },
  {
    provider: 'wise',
    walletKind: 'custodial',
    wallet: 'Wise travel money',
    legacyService: 'Example Travel Wallet',
    legacyWallet: 'Travel wallet',
    account: 'Travel dollars',
  },
  { provider: 'n26', walletKind: 'custodial', wallet: 'N26 spare account' },
  { provider: 'paypal', walletKind: 'custodial', wallet: 'PayPal online purchases' },
  { provider: 'coinbase', walletKind: 'custodial', wallet: 'Coinbase exchange wallet' },
  { provider: 'kraken', walletKind: 'custodial', wallet: 'Kraken exchange wallet' },
  { provider: 'trade-republic', walletKind: 'custodial', wallet: 'Trade Republic investing' },
];

export async function listDemoResources(request, base, kind) {
  const items = [],
    seen = new Set();
  let cursor;
  do {
    const page = (
      await request(
        `${base}/${kind}?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      )
    ).data;
    items.push(...(page.items ?? page.accounts));
    cursor = page.next_cursor;
    if (cursor && seen.has(cursor)) throw new Error('repeated structure cursor');
    seen.add(cursor);
  } while (cursor);
  return items;
}

// Only structural configuration changes. Existing operation identities and money are untouched.
export async function configureDemoServices(request, spaceId) {
  const base = `/spaces/${spaceId}`;
  const space = (await request(base)).data;
  if (space.name !== 'Alex Morgan — fictional demo')
    throw new Error('not the named synthetic demo');
  const catalog = await listDemoResources(request, base, 'service-providers');
  const providers = demoServices.map((s) =>
    catalog.find((p) => p.code === s.provider && !p.custom && !p.archived),
  );
  if (providers.some((p) => !p)) throw new Error('demo provider missing from catalog');
  const accounts = await listDemoResources(request, base, 'accounts');
  const saved = {};
  for (const kind of ['services', 'wallets', 'wallet-references'])
    saved[kind] = await listDemoResources(request, base, kind);
  function find(kind, name, legacy) {
    const matches = saved[kind].filter((r) => r.name === name || (legacy && r.name === legacy));
    if (matches.length > 1 || matches[0]?.archived)
      throw new Error('demo structure modified or ambiguous');
    return matches[0];
  }
  // Preflight names before the first write, including legacy identities retained by the original fixture.
  for (const [i, spec] of demoServices.entries()) {
    find('services', providers[i].name, spec.legacyService);
    find('wallets', spec.wallet, spec.legacyWallet);
  }
  for (const name of ['Personal cash', 'Offline bitcoin wallet']) find('wallets', name);
  for (const name of ['Demo debit card', 'Fictional address reference'])
    find('wallet-references', name);
  for (const name of [
    ...demoServices.flatMap((s) => (s.account ? [s.account] : [])),
    'Pocket cash',
    'Bitcoin savings',
  ]) {
    if (accounts.filter((a) => a.name === name).length !== 1)
      throw new Error('demo account missing or ambiguous');
  }
  async function upsert(kind, body, legacy) {
    const old = find(kind, body.name, legacy);
    if (old && Object.entries(body).every(([k, v]) => old[k] === v)) return old.id;
    const id = old?.id ?? randomUUID();
    await request(`${base}/${kind}/${id}/configuration`, {
      expected_version: old?.version ?? 0,
      ...body,
    });
    const row = (await request(`${base}/${kind}/${id}`)).data;
    saved[kind] = saved[kind].filter((r) => r.id !== id).concat(row);
    return id;
  }
  async function attach(name, walletId) {
    const account = accounts.find((a) => a.name === name);
    if (account.wallet_id !== walletId)
      await request(`${base}/accounts/${account.id}/wallet`, {
        expected_version: account.version,
        wallet_id: walletId,
      });
  }
  const walletIds = new Map();
  for (const [i, spec] of demoServices.entries()) {
    const provider = providers[i];
    const serviceId = await upsert(
      'services',
      { name: provider.name, provider: provider.code, kind: provider.kind, archived: false },
      spec.legacyService,
    );
    const walletId = await upsert(
      'wallets',
      { name: spec.wallet, service_id: serviceId, kind: spec.walletKind, archived: false },
      spec.legacyWallet,
    );
    walletIds.set(spec.provider, walletId);
    if (spec.account) await attach(spec.account, walletId);
  }
  const cash = await upsert('wallets', {
    name: 'Personal cash',
    service_id: null,
    kind: 'cash',
    archived: false,
  });
  const bitcoin = await upsert('wallets', {
    name: 'Offline bitcoin wallet',
    service_id: null,
    kind: 'self_custody',
    archived: false,
  });
  await attach('Pocket cash', cash);
  await attach('Bitcoin savings', bitcoin);
  if (!find('wallet-references', 'Demo debit card'))
    await upsert('wallet-references', {
      name: 'Demo debit card',
      wallet_id: walletIds.get('bnp-paribas'),
      kind: 'card',
      network: null,
      address: null,
      last_four: '4242',
      archived: false,
    });
  if (!find('wallet-references', 'Fictional address reference'))
    await upsert('wallet-references', {
      name: 'Fictional address reference',
      wallet_id: bitcoin,
      kind: 'address',
      network: 'bitcoin',
      address: 'synthetic-demo-address-not-for-payments',
      last_four: null,
      archived: false,
    });
  return { services: demoServices.length, wallets: demoServices.length + 2 };
}
