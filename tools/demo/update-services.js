import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createDemoClient } from './client.js';
import { configureDemoServices, listDemoResources } from './services.js';

export async function demoFinancialSnapshot(request, spaceId) {
  const base = `/spaces/${spaceId}`;
  const accounts = await listDemoResources(request, base, 'accounts');
  const hash = createHash('sha256');
  for (const account of accounts) {
    hash.update(
      JSON.stringify({
        id: account.id,
        asset_policy: account.asset_policy,
        accounting_role: account.accounting_role,
        archived: account.archived,
      }),
    );
    const balance = { ...(await request(`${base}/accounts/${account.id}/balance`)).data };
    // Ownership moves invalidate financial read snapshots without changing their quantities.
    delete balance.ledger_version;
    hash.update(JSON.stringify(balance));
  }
  let operations = 0;
  for (const kind of ['transactions', 'transfers']) {
    const seen = new Set();
    let cursor;
    do {
      const page = (
        await request(
          `${base}/${kind}?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        )
      ).data;
      for (const row of page[kind]) {
        hash.update(JSON.stringify(row));
        operations++;
      }
      cursor = page.next_cursor;
      if (cursor && seen.has(cursor)) throw new Error('repeated financial cursor');
      seen.add(cursor);
    } while (cursor);
  }
  return { fingerprint: hash.digest('hex'), operations, accounts: accounts.length };
}

export async function updateDemoServices({ origin, username, password, space_id }) {
  const request = createDemoClient(origin);
  await request('/auth/session');
  await request('/auth/session', { username, password });
  try {
    const before = await demoFinancialSnapshot(request, space_id);
    const structure = await configureDemoServices(request, space_id);
    const after = await demoFinancialSnapshot(request, space_id);
    if (JSON.stringify(before) !== JSON.stringify(after))
      throw new Error('demo finances changed during structure update');
    return { ...structure, ...after };
  } finally {
    await request('/auth/session', undefined, {}, 'DELETE');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) throw new Error('expected private demo state directory');
    const state = process.argv[2];
    async function read(name) {
      const path = join(state, name);
      if ((await stat(path)).mode & 0o077) throw new Error('demo state must be private');
      return JSON.parse(await readFile(path, 'utf8'));
    }
    const { origin } = await read('deployment.json');
    const { space_id } = await read('result.json');
    const { username, password } = await read('login.json');
    const result = await updateDemoServices({ origin, space_id, username, password });
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    process.stderr.write(
      `${JSON.stringify({ code: 'demo_structure_update_failed', status: error.httpStatus ?? null })}\n`,
    );
    process.exitCode = 1;
  }
}
