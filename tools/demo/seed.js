import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { generateDemo } from './generate.js';
import { createDemoClient } from './client.js';
import { configureDemoServices } from './services.js';

export { validateOrigin } from './client.js';

export async function seedDemo({ origin, username, password, setupSecret }, progress = () => {}) {
  const request = createDemoClient(origin);
  const initial = await request('/auth/session');
  if (!initial.data.setup_required)
    throw new Error('demo target is not an empty uninitialized instance');
  await request('/setup/owner', { username, password, setup_secret: setupSecret });
  const fixture = generateDemo();
  const space = (
    await request('/spaces', {
      name: 'Alex Morgan — fictional demo',
      timezone: 'Europe/Paris',
      default_locale: 'en',
      base_asset: { code: 'EUR' },
    })
  ).data;
  const base = `/spaces/${space.id}`;
  const files = [];
  const candidates = [];
  for (let offset = 0; offset < fixture.entries.length; offset += 5000) {
    const entries = fixture.entries.slice(offset, offset + 5000);
    const source = JSON.stringify(entries);
    const digest = createHash('sha256').update(source).digest('hex');
    const handle = `f${files.length + 1}`;
    files.push({
      file_handle: handle,
      file_sha256: digest,
      row_count: entries.length,
      bytes: Buffer.byteLength(source),
    });
    candidates.push(
      ...entries.map((entry, i) => ({
        ...entry,
        file_handle: handle,
        file_sha256: digest,
        record: i + 1,
      })),
    );
  }
  const openedAccounts = new Set();
  // Promote at most two stable files (10,000 rows), reducing repeated staging.
  for (let fileOffset = 0; fileOffset < files.length; fileOffset += 2) {
    const prefixCount = Math.min(fileOffset + 2, files.length);
    const addedRows = files
      .slice(fileOffset, prefixCount)
      .reduce((total, file) => total + file.row_count, 0);
    const prefixFiles = files.slice(0, prefixCount);
    const handles = new Set(prefixFiles.map((file) => file.file_handle));
    const prefixCandidates = candidates.filter((candidate) => handles.has(candidate.file_handle));
    const newOpeningAccounts = new Set();
    let draft = await request(`${base}/imports`, { files: prefixFiles });
    const draftPath = `${base}/imports/${draft.data.id}`;
    for (let offset = 0; offset < prefixCandidates.length; offset += 200) {
      draft = await request(
        `${draftPath}/candidates`,
        { offset, candidates: prefixCandidates.slice(offset, offset + 200) },
        { 'if-match': draft.etag },
      );
      if (offset % 5000 === 0) progress({ phase: 'staging', count: offset + 200 });
    }
    draft = await request(`${draftPath}/finalize`, {}, { 'if-match': draft.etag });
    const proposals = [];
    let offset = 0;
    do {
      const page = (await request(`${draftPath}/proposals?offset=${offset}`)).data;
      proposals.push(...page.proposals);
      offset = page.next_offset;
    } while (offset !== null);
    for (const p of proposals) {
      let decision;
      if (p.kind === 'asset') {
        decision =
          p.source_name === 'EUR'
            ? { kind: 'existing_asset', id: space.base_asset.id }
            : {
                kind: 'new_asset',
                definition: {
                  code: p.source_name,
                  kind: p.source_name === 'BTC' ? 'crypto' : 'fiat',
                  decimalPlaces: p.source_name === 'BTC' ? 8 : 2,
                  displayPrecision: p.source_name === 'BTC' ? 8 : 2,
                  network: p.source_name === 'BTC' ? 'bitcoin' : null,
                  contractAddress: null,
                },
              };
      } else if (p.kind === 'account') {
        const account = fixture.accounts.find(
          (a) => a.name === p.source_name && a.currency === p.source_currency,
        );
        if (!account) throw new Error('unexpected demo account proposal');
        const accountKey = JSON.stringify([account.name, account.currency]);
        if (account.opening !== '0' && !openedAccounts.has(accountKey))
          newOpeningAccounts.add(accountKey);
        decision = {
          kind: 'new_account',
          name: account.name,
          role: account.role,
          opening: { mode: 'amount', quantity: account.opening, effective_date: fixture.from },
        };
      } else {
        decision = { kind: `new_${p.kind}`, name: p.source_name };
      }
      draft = await request(
        `${draftPath}/decisions`,
        { proposal_id: p.id, decision: { ...decision, confirm_warnings: true } },
        { 'if-match': draft.etag },
      );
    }
    const promotionHeaders = { 'if-match': draft.etag, 'idempotency-key': randomUUID() };
    const preview = (await request(`${draftPath}/promotion/preview`, {}, promotionHeaders)).data;
    if (
      preview.candidate_count !== prefixCandidates.length ||
      preview.entry_count !== addedRows + newOpeningAccounts.size
    ) {
      throw new Error('unexpected demo promotion count');
    }
    progress({ phase: 'promotion', count: preview.entry_count });
    await request(`${draftPath}/promotion/commit`, { receipt: preview.receipt }, promotionHeaders);
    const replay = (
      await request(`${draftPath}/promotion/commit`, { receipt: preview.receipt }, promotionHeaders)
    ).data;
    if (!replay.replayed || replay.entry_count !== preview.entry_count)
      throw new Error('demo import replay mismatch');
    for (const accountKey of newOpeningAccounts) openedAccounts.add(accountKey);
  }
  const accountPage = (await request(`${base}/accounts?limit=100`)).data;
  const savedAccounts = accountPage.accounts;
  const resources = new Map(savedAccounts.map((a) => [a.name, a]));
  for (const account of fixture.accounts) {
    const saved = resources.get(account.name);
    const actual = (await request(`${base}/accounts/${saved.id}/balance`)).data;
    if (actual.quantity !== account.balance) throw new Error('demo exact balance mismatch');
  }
  progress({ phase: 'balances_verified', count: fixture.accounts.length });
  const structure = await configureDemoServices(request, space.id);
  for (const a of fixture.accounts) {
    let saved;
    saved = (await request(`${base}/accounts/${resources.get(a.name).id}`)).data;
    await request(`${base}/accounts/${saved.id}/organization`, {
      expected_version: saved.version,
      name: saved.name,
      group_name:
        a.role === 'liability' ? 'Credit' : a.name.includes('savings') ? 'Savings' : 'Everyday',
      favorite: a.name === 'Everyday account',
    });
    if (a.name === 'Previous bank') {
      saved = (await request(`${base}/accounts/${saved.id}`)).data;
      await request(`${base}/accounts/${saved.id}/archive`, {
        expected_version: saved.version,
        archived: true,
      });
    }
  }
  // Keep current count and balances unchanged while making revision workflows visible.
  const journal = (await request(`${base}/transactions?limit=1`)).data.transactions[0];
  async function correction(command) {
    const p = (await request(`${base}/journal/corrections/preview`, command)).data;
    return (await request(`${base}/journal/corrections/commit`, { command, receipt: p.receipt }))
      .data;
  }
  const edited = await correction({
    action: 'edit',
    entry_id: journal.id,
    expected_revision_id: journal.revision_id,
    transaction: {
      direction: journal.kind,
      account_id: journal.account_id,
      category_id: journal.category.id,
      amount: { asset_id: journal.asset.id, quantity: journal.quantity.replace(/^-/, '') },
      effective_date: journal.effective_date,
      comment: 'Corrected fictional purchase note',
    },
  });
  const deleted = await correction({
    action: 'delete',
    entry_id: journal.id,
    expected_revision_id: edited.journal_entry_revision_id,
  });
  await correction({
    action: 'restore',
    entry_id: journal.id,
    expected_revision_id: deleted.journal_entry_revision_id,
    restore_revision_id: journal.revision_id,
  });
  const history = (await request(`${base}/journal/${journal.id}/history`)).data;
  if (history.revisions.length !== 4) throw new Error('demo history unavailable');
  const retired = (
    await request(`${base}/categories`, { name: 'Retired hobby', direction: 'expense' })
  ).data;
  const manualCommand = {
    direction: 'expense',
    account_id: resources.get('Everyday account').id,
    category_id: retired.id,
    amount: { asset_id: space.base_asset.id, quantity: '1.23' },
    effective_date: fixture.to,
    comment: 'Voided fictional purchase',
    tags: ['Retired example'],
  };
  const manualPreview = (await request(`${base}/transactions/preview`, manualCommand)).data;
  const manual = (
    await request(`${base}/transactions/commit`, {
      command: manualCommand,
      receipt: manualPreview.receipt,
    })
  ).data;
  await correction({
    action: 'delete',
    entry_id: manual.journal_entry_id,
    expected_revision_id: manual.journal_entry_revision_id,
  });
  await request(`${base}/categories/${retired.id}/configuration`, {
    expected_version: retired.version,
    archived: true,
  });
  const retiredTag = (await request(`${base}/tags?limit=100`)).data.tags.find(
    (tag) => tag.name === 'Retired example',
  );
  if (!retiredTag) throw new Error('demo tag unavailable');
  await request(`${base}/tags/${retiredTag.id}/configuration`, {
    expected_version: retiredTag.version,
    archived: true,
  });
  let count = 0;
  const ids = new Set();
  for (const collection of ['transactions', 'transfers']) {
    let cursor;
    const cursors = new Set();
    do {
      const page = (
        await request(
          `${base}/${collection}?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        )
      ).data;
      for (const entry of page[collection]) {
        if (ids.has(entry.id)) throw new Error('duplicate demo current identity');
        ids.add(entry.id);
        count++;
      }
      cursor = page.next_cursor;
      if (cursor && cursors.has(cursor)) throw new Error('repeated demo pagination cursor');
      cursors.add(cursor);
      if (count > 25000) throw new Error('excess demo operations');
    } while (cursor);
  }
  await request(`${base}/journal?limit=50`);
  if (count !== 25000) throw new Error('demo current journal count mismatch');
  for (const account of fixture.accounts) {
    const actual = (await request(`${base}/accounts/${resources.get(account.name).id}/balance`))
      .data;
    if (actual.quantity !== account.balance)
      throw new Error('demo balance changed during feature setup');
  }
  await request('/auth/session', undefined, {}, 'DELETE');
  return {
    version: fixture.version,
    space_id: space.id,
    from: fixture.from,
    to: fixture.to,
    current_operations: count,
    accounts: fixture.accounts.length,
    services: structure.services,
    wallets: structure.wallets,
    verified_balances: fixture.accounts.map((a) => ({ currency: a.currency, quantity: a.balance })),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [configPath, resultPath] = process.argv.slice(2);
    if (!configPath || !resultPath || process.argv.length !== 4)
      throw new Error('expected private config path and new result path');
    if ((await stat(configPath)).mode & 0o077)
      throw new Error('demo configuration must be owner-readable only');
    const config = JSON.parse(await readFile(configPath, 'utf8'));
    const result = await seedDemo(config, (event) =>
      process.stdout.write(`${JSON.stringify(event)}\n`),
    );
    await writeFile(resultPath, `${JSON.stringify(result, null, 2)}\n`, {
      mode: 0o600,
      flag: 'wx',
    });
  } catch (error) {
    const frames = String(error.stack).match(/seed\.js:[0-9]+:[0-9]+/g) ?? [];
    process.stderr.write(
      `${JSON.stringify({ code: 'seed_failed', location: frames[1] ?? frames[0] ?? 'seed.js:0:0', status: error.httpStatus ?? null })}\n`,
    );
    process.exitCode = 1;
  }
}
