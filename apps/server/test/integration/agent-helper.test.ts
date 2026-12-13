import { randomUUID } from 'node:crypto';
import { chmod, cp, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, type ChildProcess } from 'node:child_process';
import {
  createServer as createHttpServer,
  request as requestHttp,
  type Server as HttpServer,
} from 'node:http';
import { createConnection, type Socket, type AddressInfo } from 'node:net';
import type { Writable } from 'node:stream';

import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { refreshSetupAuthority } from '../../src/access/setup-authority.js';
import { createMigrationDatabase } from '../../src/database.js';
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from '../../src/http/cookies.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import { createTestDatabase, withSuperuser, type TestDatabase } from './helpers/postgres.js';
import { startTestServer, type TestServerFixture } from './helpers/server.js';

const discardDatabaseErrors = { error() {} };
const ORIGIN = 'https://valtally.test';
const HOST = 'valtally.test';
const SKILL_DIRECTORY = fileURLToPath(new URL('../../../agent/src/valtally/', import.meta.url));

interface OwnerState {
  readonly session: string;
  readonly csrf: string;
  readonly csrfCookie: string;
  readonly spaceId: string;
  readonly assetId: string;
}

interface IssuedPat {
  readonly token: string;
  readonly personal_access_token: { readonly id: string };
}

let database: TestDatabase;
let fixture: TestServerFixture;
let workspace: string;
let helperServer: ChildProcess | undefined;
let helperProxy: HttpServer | undefined;

beforeEach(async () => {
  database = await createTestDatabase();
  const migration = createMigrationDatabase(database.migrationUrl, discardDatabaseErrors);
  try {
    await migrateToLatest(
      migration.db,
      await loadMigrationCatalog(productionMigrationsDirectory()),
    );
  } finally {
    await migration.close();
  }
  fixture = await startTestServer({ database });
  workspace = await mkdtemp(join(tmpdir(), 'valtally-agent-flow-'));
});

afterEach(async () => {
  if (helperServer?.exitCode === null) helperServer.kill('SIGTERM');
  if (helperProxy?.listening === true) {
    await new Promise<void>((resolve) => helperProxy?.close(() => resolve()));
  }
  await fixture.close();
  await database.drop();
  await rm(workspace, { recursive: true });
});

function cookiesOf(response: LightMyRequestResponse): Record<string, string> {
  return Object.fromEntries(response.cookies.map((cookie) => [cookie.name, cookie.value]));
}

function request(options: InjectOptions): Promise<LightMyRequestResponse> {
  return fixture.server.inject({ ...options, headers: { host: HOST, ...options.headers } });
}

async function ownerWithSpace(): Promise<OwnerState> {
  const opened = await request({ method: 'GET', url: '/api/v1/auth/session' });
  await refreshSetupAuthority(fixture.runtime.db, fixture.setupSecretPath);
  const setupValue = (await readFile(fixture.setupSecretPath, 'utf8')).trim();
  const created = await request({
    method: 'POST',
    url: '/api/v1/setup/owner',
    headers: { origin: ORIGIN, [CSRF_HEADER]: opened.json<{ csrf_token: string }>().csrf_token },
    cookies: cookiesOf(opened),
    payload: {
      username: 'owner',
      password: 'synthetic-owner-passphrase',
      setup_secret: setupValue,
    },
  });
  const jar = cookiesOf(created);
  const session = jar[SESSION_COOKIE] ?? '';
  const csrfCookie = jar[CSRF_COOKIE] ?? '';
  const csrf = created.json<{ csrf_token: string }>().csrf_token;
  const space = await request({
    method: 'POST',
    url: '/api/v1/spaces',
    cookies: { [SESSION_COOKIE]: session, [CSRF_COOKIE]: csrfCookie },
    headers: { origin: ORIGIN, [CSRF_HEADER]: csrf },
    payload: {
      name: 'Synthetic helper space',
      timezone: 'UTC',
      default_locale: 'en',
      base_asset: { code: 'EUR' },
    },
  });
  const body = space.json<{ id: string; base_asset: { id: string } }>();
  return { session, csrf, csrfCookie, spaceId: body.id, assetId: body.base_asset.id };
}

async function issue(owner: OwnerState, scopes?: readonly string[]): Promise<IssuedPat> {
  const response = await request({
    method: 'POST',
    url: `/api/v1/spaces/${owner.spaceId}/personal-access-tokens`,
    cookies: { [SESSION_COOKIE]: owner.session, [CSRF_COOKIE]: owner.csrfCookie },
    headers: { origin: ORIGIN, [CSRF_HEADER]: owner.csrf },
    payload: {
      scopes: scopes ?? [
        'space:read',
        'accounts:read',
        'accounts:write',
        'transactions:read',
        'transactions:write',
        'configuration:read',
        'configuration:write',
      ],
    },
  });
  expect(response.statusCode).toBe(201);
  return response.json<IssuedPat>();
}

function collect(child: ChildProcess): { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  child.stdout?.setEncoding('utf8').on('data', (value: string) => stdout.push(value));
  child.stderr?.setEncoding('utf8').on('data', (value: string) => stderr.push(value));
  return { stdout, stderr };
}

async function waitForLine(child: ChildProcess, chunks: string[]): Promise<string> {
  const present = chunks.join('').indexOf('\n');
  if (present >= 0) return chunks.join('').slice(0, present + 1);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('helper readiness timed out')), 5_000);
    const onData = () => {
      const text = chunks.join('');
      const newline = text.indexOf('\n');
      if (newline < 0) return;
      clearTimeout(timer);
      child.stdout?.off('data', onData);
      resolve(text.slice(0, newline + 1));
    };
    child.stdout?.on('data', onData);
    child.once('exit', () => {
      clearTimeout(timer);
      reject(new Error('helper exited before readiness'));
    });
  });
}

async function waitForClose(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  await new Promise<void>((resolve) => child.once('close', () => resolve()));
}

async function runClient(
  helper: string,
  arguments_: readonly string[],
  input?: Readonly<Record<string, unknown>>,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [helper, ...arguments_], {
      env: { LANG: 'C' },
      cwd: workspace,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    });
    const output = collect(child);
    if (input !== undefined) child.stdin?.end(`${JSON.stringify(input)}\n`);
    child.once('error', reject);
    child.once('close', (code) =>
      resolve({ code, stdout: output.stdout.join(''), stderr: output.stderr.join('') }),
    );
  });
}

async function installSkill(): Promise<string> {
  const directory = await mkdtemp(join(workspace, 'user-skills-'));
  const artifact = join(directory, 'runtime.json');
  const packager = fileURLToPath(
    new URL('../../../../scripts/package-runtime-skill.js', import.meta.url),
  );
  for (const args of [
    ['build', artifact],
    ['install', artifact, directory],
  ]) {
    const result = await runClient(packager, args);
    expect(result.code === 0 && result.stderr === '').toBe(true);
  }
  return join(directory, 'valtally');
}

it('drives the public account and transaction flow from a copied skill with a PAT supplied only by inherited FD', async () => {
  const owner = await ownerWithSpace();
  const issued = await issue(owner);
  const helperSecrets = [issued.token];
  await fixture.server.listen({ host: '127.0.0.1', port: 0 });
  const address = fixture.server.server.address() as AddressInfo;
  let interruptNextCommit = false;
  let commitRequests = 0;
  helperProxy = createHttpServer((incoming, outgoing) => {
    const path = incoming.url ?? '/';
    const isOpeningCommit = path.endsWith('/opening/commit');
    const isCommit = isOpeningCommit || path.endsWith('/transfers/commit');
    if (isCommit) commitRequests += 1;
    const interrupt = isCommit && interruptNextCommit;
    if (interrupt) interruptNextCommit = false;
    const upstream = requestHttp(
      {
        hostname: '127.0.0.1',
        port: address.port,
        method: incoming.method,
        path,
        headers: incoming.headers,
      },
      (response) => {
        if (interrupt) {
          response.resume();
          response.once('end', () => outgoing.destroy());
          return;
        }
        outgoing.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(outgoing);
      },
    );
    upstream.once('error', () => outgoing.destroy());
    incoming.pipe(upstream);
  });
  await new Promise<void>((resolve) => helperProxy?.listen(0, '127.0.0.1', resolve));
  const proxyAddress = helperProxy.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${String(proxyAddress.port)}`;

  const copied = await installSkill();
  const socketParent = join(workspace, 'socket');
  await cp(copied, join(workspace, 'copy-proof'), { recursive: true });
  await chmod(workspace, 0o700);
  await mkdir(socketParent, { mode: 0o700 });
  const socket = join(socketParent, 'helper.sock');
  const helper = join(copied, 'scripts/helper.ts');

  helperServer = spawn(
    process.execPath,
    [
      helper,
      'serve',
      '--base-url',
      baseUrl,
      '--space-id',
      owner.spaceId,
      '--socket',
      socket,
      '--token-fd',
      '3',
    ],
    { env: { LANG: 'C' }, stdio: ['ignore', 'pipe', 'pipe', 'pipe'] },
  );
  const serverOutput = collect(helperServer);
  const tokenInput = helperServer.stdio[3] as Writable;
  tokenInput.on('error', () => undefined);
  tokenInput.end(issued.token);
  const assertSafeDiagnostics = (...values: readonly string[]): void => {
    expect({
      credential_exposed: values.some((value) =>
        helperSecrets.some((secret) => value.includes(secret)),
      ),
      opening_receipt_exposed: values.some((value) => value.includes('vlt_opening_preview_1.')),
      transaction_receipt_exposed: values.some((value) =>
        value.includes('vlt_transaction_preview_1.'),
      ),
      transfer_receipt_exposed: values.some((value) => value.includes('vlt_transfer_preview_1.')),
    }).toEqual({
      credential_exposed: false,
      opening_receipt_exposed: false,
      transaction_receipt_exposed: false,
      transfer_receipt_exposed: false,
    });
  };
  const servingLine = await waitForLine(helperServer, serverOutput.stdout);
  assertSafeDiagnostics(servingLine, ...serverOutput.stderr);
  expect(JSON.parse(servingLine)).toMatchObject({
    ok: true,
    state: 'serving',
  });
  expect((await lstat(socket)).mode & 0o777).toBe(0o600);

  const outputs = [] as string[];
  const runSafeClient = async (
    arguments_: readonly string[],
    input?: Readonly<Record<string, unknown>>,
  ) => {
    const outcome = await runClient(helper, arguments_, input);
    assertSafeDiagnostics(outcome.stdout, outcome.stderr);
    return outcome;
  };
  const invoke = async (
    arguments_: readonly string[],
    input?: Readonly<Record<string, unknown>>,
  ) => {
    const outcome = await runSafeClient([...arguments_, '--socket', socket], input);
    expect(outcome.code).toBe(0);
    expect(outcome.stderr).toBe('');
    expect(outcome.stdout.length).toBeLessThanOrEqual(65_536);
    outputs.push(outcome.stdout);
    return JSON.parse(outcome.stdout) as { ok: boolean; data?: Record<string, unknown> };
  };
  const safePreview = (outcome: { ok: boolean; data?: Record<string, unknown> }) => ({
    ok: outcome.ok,
    data: {
      kind: outcome.data?.['kind'],
      command: outcome.data?.['command'],
      consequences: outcome.data?.['consequences'],
      projected_balance: outcome.data?.['projected_balance'],
      projected_balances: outcome.data?.['projected_balances'],
    },
  });

  expect(await invoke(['status'])).toMatchObject({ ok: true });
  expect(await invoke(['list-accounts', '--limit', '200'])).toMatchObject({
    ok: true,
    data: { accounts: [] },
  });
  const commandId = randomUUID();
  const created = await invoke(['create-account'], {
    command_id: commandId,
    name: 'Synthetic helper account',
    account_type: 'generic',
    accounting_role: 'liability',
    asset_id: owner.assetId,
  });
  const createdId = created.data?.['account_id'];
  const accountId = typeof createdId === 'string' ? createdId : '';
  expect(accountId).toMatch(/^[0-9a-f-]{36}$/);
  const replay = await runSafeClient(['create-account', '--socket', socket], {
    command_id: commandId,
    name: 'Synthetic helper account',
    account_type: 'generic',
    accounting_role: 'liability',
    asset_id: owner.assetId,
  });
  expect(replay.code).toBe(0);
  expect(JSON.parse(replay.stdout)).toEqual({ ok: true, data: { account_id: accountId } });
  const conflict = await runSafeClient(['create-account', '--socket', socket], {
    command_id: commandId,
    name: 'Synthetic changed account',
    account_type: 'generic',
    accounting_role: 'liability',
    asset_id: owner.assetId,
  });
  expect(conflict.code).toBe(1);
  expect(JSON.parse(conflict.stdout)).toMatchObject({
    ok: false,
    error: { status: 409, code: 'idempotency_conflict' },
  });
  expect(await invoke(['get-account', '--account-id', accountId])).toMatchObject({
    ok: true,
    data: { id: accountId, accounting_role: 'liability', normal_balance: 'credit' },
  });
  expect(await invoke(['list-accounts'])).toMatchObject({
    ok: true,
    data: { accounts: [expect.objectContaining({ id: accountId })] },
  });

  expect(await invoke(['get-account-balance', '--account-id', accountId])).toMatchObject({
    ok: true,
    data: { account_id: accountId, quantity: '0', natural_quantity: '0' },
  });

  const openingInput = {
    command_id: randomUUID(),
    account_id: accountId,
    asset_id: owner.assetId,
    quantity: '21.5',
    effective_date: '2000-01-01',
  };
  const preview = await invoke(['preview-opening'], openingInput);
  expect(safePreview(preview)).toMatchObject({
    ok: true,
    data: {
      command: { amount: { asset_id: owner.assetId, quantity: '21.5' } },
      consequences: [
        { leg: 'account', account_id: accountId, quantity: '-21.5' },
        { leg: 'opening_equity', quantity: '21.5' },
      ],
      projected_balance: { quantity: '-21.5', natural_quantity: '21.5' },
    },
  });
  expect(Object.hasOwn(preview.data ?? {}, 'receipt')).toBe(false);
  const receiptHandle = preview.data?.['receipt_handle'];
  if (typeof receiptHandle !== 'string') throw new Error('helper omitted its local receipt handle');
  const committed = await invoke(['commit-opening'], {
    ...openingInput,
    receipt_handle: receiptHandle,
  });
  expect(committed).toMatchObject({
    ok: true,
    data: {
      ledger_version: '1',
    },
  });
  expect(typeof committed.data?.['journal_entry_id']).toBe('string');
  expect(typeof committed.data?.['journal_entry_revision_id']).toBe('string');
  expect(await invoke(['get-account-balance', '--account-id', accountId])).toMatchObject({
    ok: true,
    data: { account_id: accountId, quantity: '-21.5', natural_quantity: '21.5' },
  });

  const initialCategories = await invoke(['list-categories']);
  expect(initialCategories.ok).toBe(true);
  expect(initialCategories.data?.['categories']).toHaveLength(58);
  const category = await invoke(['create-category'], {
    command_id: randomUUID(),
    name: 'Synthetic groceries',
    direction: 'expense',
  });
  const categoryId = category.data?.['id'];
  if (typeof categoryId !== 'string') throw new Error('helper omitted the category result');
  const categories = await invoke(['list-categories']);
  expect(categories.ok).toBe(true);
  expect(categories.data?.['categories']).toHaveLength(59);
  expect(categories.data?.['categories']).toContainEqual(
    expect.objectContaining({ id: categoryId, direction: 'expense' }),
  );
  const existingTagId = randomUUID();
  const existingTagName = ' Synthetic, long helper tag '.repeat(12);
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query('INSERT INTO tags(id,financial_space_id,name) VALUES ($1,$2,$3)', [
      existingTagId,
      owner.spaceId,
      existingTagName,
    ]);
  });
  const transactionInput = {
    command_id: randomUUID(),
    direction: 'expense',
    account_id: accountId,
    category_id: categoryId,
    asset_id: owner.assetId,
    quantity: '2',
    comment: 'Synthetic helper journal note',
    tags: ['Synthetic helper journal tag'],
    tag_ids: [existingTagId],
    effective_date: '2000-01-01',
  };
  const transactionPreview = await invoke(['preview-transaction'], transactionInput);
  expect(safePreview(transactionPreview)).toMatchObject({
    ok: true,
    data: {
      consequences: [
        { leg: 'account', account_id: accountId, quantity: '-2' },
        { leg: 'category', category_id: categoryId, quantity: '2' },
      ],
      projected_balance: { quantity: '-23.5', natural_quantity: '23.5' },
    },
  });
  expect(Object.hasOwn(transactionPreview.data ?? {}, 'receipt')).toBe(false);
  const transactionHandle = transactionPreview.data?.['receipt_handle'];
  if (typeof transactionHandle !== 'string') {
    throw new Error('helper omitted its local transaction receipt handle');
  }
  expect(/^[A-Za-z0-9_-]{43}$/.test(transactionHandle) && transactionHandle !== receiptHandle).toBe(
    true,
  );
  for (const metadata of [
    { tag_ids: [] },
    { comment: 'Changed synthetic metadata' },
    { tags: ['Changed synthetic tag'] },
  ]) {
    const changed = await runSafeClient(['commit-transaction', '--socket', socket], {
      ...transactionInput,
      ...metadata,
      receipt_handle: transactionHandle,
    });
    expect(changed.code).toBe(1);
    expect(JSON.parse(changed.stdout)).toMatchObject({
      ok: false,
      error: { code: 'receipt_binding_changed' },
    });
  }
  const wrongOperation = await runSafeClient(['commit-opening', '--socket', socket], {
    ...openingInput,
    receipt_handle: transactionHandle,
  });
  expect(wrongOperation.code).toBe(1);
  expect(JSON.parse(wrongOperation.stdout)).toMatchObject({
    ok: false,
    error: { code: 'receipt_binding_changed' },
  });
  // Receive a commit over the local socket without acknowledging delivery. The
  // next CLI call must reauthorize exact replay, then consume the handle.
  const unacknowledged = await new Promise<string>((resolve, reject) => {
    const client = createConnection(socket);
    let output = '';
    client.setEncoding('utf8');
    client.once('connect', () =>
      client.end(
        `${JSON.stringify({
          command: 'commit-transaction',
          ...transactionInput,
          receipt_handle: transactionHandle,
        })}\n`,
      ),
    );
    client.on('data', (chunk: string) => {
      output += chunk;
    });
    client.once('end', () => resolve(output));
    client.once('error', reject);
  });
  assertSafeDiagnostics(unacknowledged);
  expect((JSON.parse(unacknowledged) as { ok: boolean }).ok).toBe(true);
  expect(
    await invoke(['commit-transaction'], {
      ...transactionInput,
      receipt_handle: transactionHandle,
    }),
  ).toMatchObject({ ok: true, data: { ledger_version: '2' } });
  const consumedTransaction = await runSafeClient(['commit-transaction', '--socket', socket], {
    ...transactionInput,
    receipt_handle: transactionHandle,
  });
  expect((JSON.parse(consumedTransaction.stdout) as { error: { code: string } }).error.code).toBe(
    'receipt_handle_unknown',
  );
  const journal = await invoke(['list-journal'], {
    account_id: accountId,
    search: 'Synthetic helper journal note',
    limit: 1,
  });
  expect(journal).toMatchObject({
    ok: true,
    data: {
      operations: [
        expect.objectContaining({
          comment: 'Synthetic helper journal note',
          tags: expect.arrayContaining([
            'Synthetic helper journal tag',
            existingTagName,
          ]) as unknown,
        }),
      ],
      summary: [expect.objectContaining({ closing: '-23.5', expense: '2' })],
    },
  });
  expect(await invoke(['list-tags'])).toMatchObject({
    ok: true,
    data: {
      tags: expect.arrayContaining([
        expect.objectContaining({ name: 'Synthetic helper journal tag' }),
        expect.objectContaining({ id: existingTagId, name: existingTagName }),
      ]) as unknown,
    },
  });
  expect(await invoke(['list-transactions', '--account-id', accountId])).toMatchObject({
    ok: true,
    data: {
      transactions: [
        expect.objectContaining({
          kind: 'expense',
          account_id: accountId,
          quantity: '-2',
        }),
      ],
    },
  });
  expect(await invoke(['get-account-balance', '--account-id', accountId])).toMatchObject({
    ok: true,
    data: { quantity: '-23.5', natural_quantity: '23.5', ledger_version: '2' },
  });

  const transferDestination = await invoke(['create-account'], {
    command_id: randomUUID(),
    name: 'Synthetic transfer destination',
    account_type: 'generic',
    accounting_role: 'asset',
    asset_id: owner.assetId,
  });
  const transferDestinationId = transferDestination.data?.['account_id'];
  if (typeof transferDestinationId !== 'string') {
    throw new Error('helper omitted the transfer destination account result');
  }
  const transferInput = {
    tag_ids: [existingTagId],
    command_id: randomUUID(),
    source_account_id: accountId,
    destination_account_id: transferDestinationId,
    source_asset_id: owner.assetId,
    source_quantity: '1',
    destination_asset_id: owner.assetId,
    destination_quantity: '1',
    effective_date: '2000-01-01',
  };
  const transferPreview = await invoke(['preview-transfer'], transferInput);
  expect(safePreview(transferPreview)).toMatchObject({
    ok: true,
    data: {
      kind: 'same_asset',
      consequences: [
        expect.objectContaining({ leg: 'source', quantity: '-1' }),
        expect.objectContaining({ leg: 'destination', quantity: '1' }),
      ],
    },
  });
  expect(Object.hasOwn(transferPreview.data ?? {}, 'receipt')).toBe(false);
  const transferHandle = transferPreview.data?.['receipt_handle'];
  if (typeof transferHandle !== 'string') {
    throw new Error('helper omitted its local transfer receipt handle');
  }
  for (const metadata of [
    { tag_ids: [] },
    { comment: 'Changed synthetic metadata' },
    { tags: ['Changed synthetic tag'] },
  ]) {
    const changed = await runSafeClient(['commit-transfer', '--socket', socket], {
      ...transferInput,
      ...metadata,
      receipt_handle: transferHandle,
    });
    expect(changed.code).toBe(1);
    expect(JSON.parse(changed.stdout)).toMatchObject({
      ok: false,
      error: { code: 'receipt_binding_changed' },
    });
  }
  const transferWrongOperation = await runSafeClient(['commit-opening', '--socket', socket], {
    ...openingInput,
    receipt_handle: transferHandle,
  });
  expect(transferWrongOperation.code).toBe(1);
  expect(JSON.parse(transferWrongOperation.stdout)).toMatchObject({
    ok: false,
    error: { code: 'receipt_binding_changed' },
  });
  interruptNextCommit = true;
  const transferInterrupted = await runSafeClient(['commit-transfer', '--socket', socket], {
    ...transferInput,
    receipt_handle: transferHandle,
  });
  expect(transferInterrupted.code).toBe(1);
  expect(JSON.parse(transferInterrupted.stdout)).toMatchObject({
    ok: false,
    error: { code: 'api_unavailable' },
  });
  // The producer committed before the response was lost. Changing the command is
  // rejected locally; the unchanged retry must return the original ledger version.
  expect(
    await invoke(['get-account-balance', '--account-id', transferDestinationId]),
  ).toMatchObject({
    ok: true,
    data: { quantity: '1', ledger_version: '3' },
  });
  const changedTransferRetry = await runSafeClient(['commit-transfer', '--socket', socket], {
    ...transferInput,
    source_quantity: '2',
    destination_quantity: '2',
    receipt_handle: transferHandle,
  });
  expect(changedTransferRetry.code).toBe(1);
  expect(JSON.parse(changedTransferRetry.stdout)).toMatchObject({
    ok: false,
    error: { code: 'receipt_binding_changed' },
  });
  expect(
    await invoke(['commit-transfer'], { ...transferInput, receipt_handle: transferHandle }),
  ).toMatchObject({ ok: true, data: { ledger_version: '3' } });
  const transferUsedHandle = await runSafeClient(['commit-transfer', '--socket', socket], {
    ...transferInput,
    receipt_handle: transferHandle,
  });
  expect(transferUsedHandle.code).toBe(1);
  expect(JSON.parse(transferUsedHandle.stdout)).toMatchObject({
    ok: false,
    error: { code: 'receipt_handle_unknown' },
  });
  for (const visibleAccountId of [accountId, transferDestinationId]) {
    expect(
      await invoke(['list-transfers', '--account-id', visibleAccountId, '--limit', '1']),
    ).toMatchObject({
      ok: true,
      data: { transfers: [expect.objectContaining({ kind: 'same_asset' })] },
    });
  }
  expect(await invoke(['get-overview', '--limit', '1'])).toMatchObject({
    ok: true,
    data: {
      ledger_version: '3',
      valuation_complete: true,
      recent_activity: [expect.objectContaining({ kind: 'transfer', ledger_version: '3' })],
    },
  });

  const reportAsset = (await invoke(['get-account-balance', '--account-id', accountId])).data?.[
    'asset'
  ] as { id: string };
  const periodReport = await invoke(['get-period-report'], {
    asset_id: reportAsset.id,
    group: 'months',
  });
  expect(periodReport).toMatchObject({ ok: true, data: { ledger_version: '3' } });
  expect(Array.isArray(periodReport.data?.['months'])).toBe(true);
  expect(await invoke(['get-report-analysis'], { asset_id: reportAsset.id })).toMatchObject({
    ok: true,
    data: { ledger_version: '3' },
  });
  expect(await invoke(['get-valuation'], {})).toMatchObject({
    ok: true,
    data: { asset: { id: reportAsset.id } },
  });
  const exportFirst = await invoke(['export-journal'], { asset_id: reportAsset.id, limit: 1 });
  expect(exportFirst).toMatchObject({
    ok: true,
    data: { ledger_version: '3' },
  });
  expect(exportFirst.data?.['operations']).toHaveLength(1);
  expect(typeof exportFirst.data?.['next_cursor']).toBe('string');
  expect(
    await invoke(['export-journal'], {
      asset_id: reportAsset.id,
      limit: 50,
      cursor: exportFirst.data?.['next_cursor'],
      ledger_version: exportFirst.data?.['ledger_version'],
      selection_version: exportFirst.data?.['selection_version'],
    }),
  ).toMatchObject({ ok: true, data: { next_cursor: null, ledger_version: '3' } });
  const taggedJournal = await invoke(['list-journal'], { tag_id: existingTagId, limit: 10 });
  expect(taggedJournal.ok).toBe(true);
  expect(taggedJournal.data?.['operations']).toHaveLength(2);
  expect(taggedJournal.data?.['operations']).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: 'transfer', tags: [existingTagName] }),
      expect.objectContaining({
        kind: 'expense',
        tags: expect.arrayContaining([existingTagName]) as unknown,
      }),
    ]),
  );

  const assetLabels = {
    command_id: randomUUID(),
    asset_id: owner.assetId,
    expected_version: 1,
    display_name: 'Synthetic helper unit',
    short_designation: 'SHU',
  };
  const labelled = await invoke(['set-asset-presentation'], assetLabels);
  expect(labelled).toMatchObject({ ok: true, data: { resource_id: owner.assetId } });
  expect(await invoke(['set-asset-presentation'], assetLabels)).toEqual(labelled);
  expect(await invoke(['list-assets', '--limit', '1'])).toMatchObject({
    ok: true,
    data: {
      assets: [
        expect.objectContaining({
          id: owner.assetId,
          display_name: 'Synthetic helper unit',
          short_designation: 'SHU',
        }),
      ],
    },
  });
  expect(
    await invoke(['list-entry-choices'], {
      kind: 'tag',
      search: existingTagName.slice(0, 100),
      limit: 1,
    }),
  ).toMatchObject({
    ok: true,
    data: {
      recent: [expect.objectContaining({ id: existingTagId, name: existingTagName, uses: '2' })],
    },
  });
  const accountVersion = (await invoke(['get-account', '--account-id', accountId])).data?.[
    'version'
  ];
  const archiveInput = {
    command_id: randomUUID(),
    account_id: accountId,
    expected_version: accountVersion,
    archived: true,
  };
  expect(await invoke(['set-account-archived'], archiveInput)).toMatchObject({
    ok: true,
    data: { resource_id: accountId },
  });
  expect(await invoke(['set-account-archived'], archiveInput)).toMatchObject({ ok: true });
  expect(await invoke(['list-accounts', '--state', 'archived'])).toMatchObject({
    ok: true,
    data: { accounts: [expect.objectContaining({ id: accountId, archived: true })] },
  });
  expect(await invoke(['get-account-balance', '--account-id', accountId])).toMatchObject({
    ok: true,
    data: { asset: { short_designation: 'SHU' } },
  });
  expect(
    await invoke(['set-account-archived'], {
      ...archiveInput,
      command_id: randomUUID(),
      expected_version: Number(accountVersion) + 1,
      archived: false,
    }),
  ).toMatchObject({ ok: true });

  const organizationInput = {
    command_id: randomUUID(),
    account_id: accountId,
    expected_version: Number(accountVersion) + 2,
    name: 'Synthetic organized helper account',
    group_name: 'Trips',
    favorite: true,
  };
  const organized = await invoke(['set-account-organization'], organizationInput);
  expect(organized).toMatchObject({ ok: true, data: { resource_id: accountId } });
  expect(await invoke(['set-account-organization'], organizationInput)).toEqual(organized);
  expect(
    await invoke([
      'list-accounts',
      '--search',
      'organized helper',
      '--group-name',
      'Trips',
      '--favorite',
      'true',
    ]),
  ).toMatchObject({
    ok: true,
    data: {
      accounts: [expect.objectContaining({ id: accountId, group_name: 'Trips', favorite: true })],
    },
  });

  const referenceInput = {
    command_id: randomUUID(),
    resource_id: categoryId,
    expected_version: 1,
    name: 'Synthetic renamed helper category',
    archived: true,
  };
  const referenceSaved = await invoke(['set-category'], referenceInput);
  expect(referenceSaved).toMatchObject({ ok: true, data: { resource_id: categoryId } });
  expect(await invoke(['set-category'], referenceInput)).toEqual(referenceSaved);
  expect(await invoke(['get-category'], { resource_id: categoryId })).toMatchObject({
    ok: true,
    data: { id: categoryId, version: 2, archived: true },
  });
  expect(
    await invoke(['list-categories', '--state', 'archived', '--search', 'renamed helper']),
  ).toMatchObject({
    ok: true,
    data: { categories: [expect.objectContaining({ id: categoryId })] },
  });
  expect(
    await invoke(['set-category'], {
      ...referenceInput,
      command_id: randomUUID(),
      expected_version: 2,
      archived: false,
    }),
  ).toMatchObject({ ok: true });

  const tagUpdate = {
    command_id: randomUUID(),
    resource_id: existingTagId,
    expected_version: 1,
    archived: true,
  };
  expect(await invoke(['set-tag'], tagUpdate)).toMatchObject({
    ok: true,
    data: { resource_id: existingTagId },
  });
  expect(await invoke(['get-tag'], { resource_id: existingTagId })).toMatchObject({
    ok: true,
    data: { id: existingTagId, version: 2, archived: true },
  });
  expect(await invoke(['list-tags', '--state', 'archived'])).toMatchObject({
    ok: true,
    data: { tags: [expect.objectContaining({ id: existingTagId, name: existingTagName })] },
  });
  expect(
    await invoke(['set-tag'], {
      ...tagUpdate,
      command_id: randomUUID(),
      expected_version: 2,
      archived: false,
    }),
  ).toMatchObject({ ok: true });

  const recoveryCreate = await invoke(['create-account'], {
    command_id: randomUUID(),
    name: 'Synthetic recovery account',
    account_type: 'generic',
    accounting_role: 'asset',
    asset_id: owner.assetId,
  });
  const recoveryAccountId = recoveryCreate.data?.['account_id'];
  if (typeof recoveryAccountId !== 'string') throw new Error('helper omitted the account result');
  const recoveryInput = {
    command_id: randomUUID(),
    account_id: recoveryAccountId,
    asset_id: owner.assetId,
    quantity: '3',
    effective_date: '2000-01-01',
  };
  const cancelledPreview = await invoke(['preview-opening'], recoveryInput);
  const cancelledHandle = cancelledPreview.data?.['receipt_handle'];
  if (typeof cancelledHandle !== 'string')
    throw new Error('helper omitted its local receipt handle');
  expect(await invoke(['cancel-preview', '--receipt-handle', cancelledHandle])).toMatchObject({
    ok: true,
    data: { cancelled: true },
  });
  const cancelledCommit = await runSafeClient(['commit-opening', '--socket', socket], {
    ...recoveryInput,
    receipt_handle: cancelledHandle,
  });
  expect(cancelledCommit.code).toBe(1);
  expect(JSON.parse(cancelledCommit.stdout)).toMatchObject({
    ok: false,
    error: { code: 'receipt_handle_unknown' },
  });

  const recoveryBalance = await invoke(['get-account-balance', '--account-id', recoveryAccountId]);
  const recoveryVersion = recoveryBalance.data?.['ledger_version'];
  if (typeof recoveryVersion !== 'string') throw new Error('helper omitted the ledger version');
  const retryPreview = await invoke(['preview-opening'], recoveryInput);
  const retryHandle = retryPreview.data?.['receipt_handle'];
  if (typeof retryHandle !== 'string') throw new Error('helper omitted its local receipt handle');
  interruptNextCommit = true;
  const interrupted = await runSafeClient(['commit-opening', '--socket', socket], {
    ...recoveryInput,
    receipt_handle: retryHandle,
  });
  expect(interrupted.code).toBe(1);
  expect(JSON.parse(interrupted.stdout)).toMatchObject({
    ok: false,
    error: { code: 'api_unavailable' },
  });
  const recovered = await invoke(['commit-opening'], {
    ...recoveryInput,
    receipt_handle: retryHandle,
  });
  expect(recovered).toMatchObject({
    ok: true,
    data: { ledger_version: (BigInt(recoveryVersion) + 1n).toString() },
  });
  const usedHandle = await runSafeClient(['commit-opening', '--socket', socket], {
    ...recoveryInput,
    receipt_handle: retryHandle,
  });
  expect(usedHandle.code).toBe(1);
  expect(JSON.parse(usedHandle.stdout)).toMatchObject({
    ok: false,
    error: { code: 'receipt_handle_unknown' },
  });
  expect(commitRequests).toBe(5);
  const correctionEntry = (
    journal.data?.['operations'] as { id: string; revision_id: string }[]
  )[0]!;
  let expectedCorrection = correctionEntry.revision_id;
  for (const action of ['delete', 'restore'] as const) {
    const input = {
      command_id: randomUUID(),
      correction: {
        entry_id: correctionEntry.id,
        expected_revision_id: expectedCorrection,
        action,
        ...(action === 'restore' ? { restore_revision_id: correctionEntry.revision_id } : {}),
      },
    };
    const preview = await invoke(['preview-correction'], input);
    expect(preview.ok).toBe(true);
    expect(preview.data).not.toHaveProperty('receipt');
    const handle = preview.data?.['receipt_handle'];
    expect(typeof handle).toBe('string');
    const result = await invoke(['commit-correction'], { ...input, receipt_handle: handle });
    expect(result.ok).toBe(true);
    expectedCorrection = result.data?.['journal_entry_revision_id'] as string;
    const history = await invoke(['list-history'], { entry_id: correctionEntry.id, limit: 1 });
    expect(history.data?.['current_revision_id']).toBe(expectedCorrection);
    expect(history.data?.['revisions']).toMatchObject([
      { state: action === 'delete' ? 'deleted' : 'posted' },
    ]);
  }
  const customId = randomUUID();
  const customCommand = {
    resource_id: customId,
    command_id: randomUUID(),
    configuration: {
      expected_version: 0,
      name: 'Synthetic helper provider',
      kind: 'bank',
      archived: false,
    },
  };
  expect(await invoke(['set-custom-service-provider'], customCommand)).toMatchObject({
    ok: true,
    data: { resource_id: customId },
  });
  expect(await invoke(['set-custom-service-provider'], customCommand)).toMatchObject({
    ok: true,
    data: { resource_id: customId },
  });
  expect(await invoke(['get-custom-service-provider'], { resource_id: customId })).toMatchObject({
    ok: true,
    data: { id: customId, name: 'Synthetic helper provider' },
  });
  expect(
    await invoke(['list-service-providers'], { search: 'Synthetic helper provider', limit: 1 }),
  ).toMatchObject({
    ok: true,
    data: { items: [{ id: customId, code: 'custom.' + customId }], next_cursor: null },
  });
  expect(await invoke(['list-service-providers'], { search: 'KuCoin', limit: 1 })).toMatchObject({
    ok: true,
    data: { items: [{ code: 'kucoin' }], next_cursor: null },
  });
  const serviceId = randomUUID(),
    walletId = randomUUID(),
    referenceId = randomUUID();
  expect(
    await invoke(['set-service'], {
      resource_id: serviceId,
      command_id: randomUUID(),
      configuration: {
        expected_version: 0,
        name: 'Synthetic helper KuCoin',
        provider: 'kucoin',
        kind: 'exchange',
        archived: false,
      },
    }),
  ).toMatchObject({ ok: true, data: { resource_id: serviceId } });
  expect(
    await invoke(['set-wallet'], {
      resource_id: walletId,
      command_id: randomUUID(),
      configuration: {
        expected_version: 0,
        name: 'Synthetic helper Spot',
        service_id: serviceId,
        kind: 'custodial',
        archived: false,
      },
    }),
  ).toMatchObject({ ok: true, data: { resource_id: walletId } });
  const walletCommand = {
    resource_id: walletId,
    command_id: randomUUID(),
    configuration: {
      name: 'Synthetic helper position',
      account_type: 'generic',
      accounting_role: 'asset',
      asset_policy: { kind: 'single_asset', asset: { id: owner.assetId } },
    },
  };
  const walletAccount = await invoke(['create-wallet-account'], walletCommand);
  expect(walletAccount.ok).toBe(true);
  expect(await invoke(['create-wallet-account'], walletCommand)).toEqual(walletAccount);
  expect(await invoke(['get-wallet'], { resource_id: walletId })).toMatchObject({
    ok: true,
    data: { id: walletId, service_id: serviceId },
  });
  expect(await invoke(['list-services'], { limit: 1 })).toMatchObject({
    ok: true,
    data: { items: [{ id: serviceId }], next_cursor: null },
  });
  expect(
    await invoke(['set-wallet-reference'], {
      resource_id: referenceId,
      command_id: randomUUID(),
      configuration: {
        expected_version: 0,
        name: 'Synthetic helper card',
        wallet_id: walletId,
        kind: 'card',
        network: null,
        address: null,
        last_four: '1234',
        archived: false,
      },
    }),
  ).toMatchObject({ ok: true });
  expect(await invoke(['get-wallet-reference'], { resource_id: referenceId })).toMatchObject({
    ok: true,
    data: { last_four: '1234' },
  });
  expect(
    await invoke(['set-account-wallet'], {
      resource_id: walletAccount.data?.['account_id'],
      command_id: randomUUID(),
      configuration: { expected_version: 1, wallet_id: null },
    }),
  ).toMatchObject({ ok: true });
  const interruptedSessionInput = { ...transactionInput, command_id: randomUUID() };
  const outstanding = await invoke(['preview-transaction'], interruptedSessionInput);
  let lostSessionHandle = outstanding.data?.['receipt_handle'];
  expect(typeof lostSessionHandle).toBe('string');
  expect(await invoke(['stop'])).toMatchObject({ ok: true, data: { stopped: true } });

  if (helperServer.exitCode === null) {
    await new Promise<void>((resolve) => helperServer?.once('close', () => resolve()));
  }
  expect(
    await lstat(socket).then(
      () => false,
      () => true,
    ),
  ).toBe(true);
  // An unused receipt cannot cross a new PAT session, nor survive SIGKILL.
  const replacementPat = await issue(owner);
  helperSecrets.push(replacementPat.token);
  for (const mode of ['new actor', 'after crash'] as const) {
    helperServer = spawn(
      process.execPath,
      [
        helper,
        'serve',
        '--base-url',
        baseUrl,
        '--space-id',
        owner.spaceId,
        '--socket',
        socket,
        '--token-fd',
        '3',
      ],
      {
        cwd: workspace,
        env: { LANG: 'C' },
        stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
      },
    );
    const restartedOutput = collect(helperServer);
    const input = helperServer.stdio[3] as Writable;
    input.on('error', () => undefined);
    input.end(replacementPat.token);
    await waitForLine(helperServer, restartedOutput.stdout);
    const unavailable = await runSafeClient(['commit-transaction', '--socket', socket], {
      ...interruptedSessionInput,
      receipt_handle: lostSessionHandle,
    });
    expect((JSON.parse(unavailable.stdout) as { error: { code: string } }).error.code).toBe(
      'receipt_handle_unknown',
    );
    if (mode === 'new actor') {
      lostSessionHandle = (await invoke(['preview-transaction'], interruptedSessionInput)).data?.[
        'receipt_handle'
      ];
      helperServer.kill('SIGKILL');
    } else {
      expect(await invoke(['stop'])).toMatchObject({ ok: true });
    }
    await waitForClose(helperServer);
    const diagnostics = [...restartedOutput.stdout, ...restartedOutput.stderr];
    assertSafeDiagnostics(...diagnostics);
    expect(diagnostics.some((value) => value.includes(replacementPat.token))).toBe(false);
  }
  const audit = await withSuperuser(database.superuserUrl, (client) =>
    client.query<{ attributed: boolean }>(
      `SELECT authentication_personal_access_token_id = $1 AS attributed
         FROM audit_events
        WHERE action = 'account.created' AND target_id = $2`,
      [issued.personal_access_token.id, accountId],
    ),
  );
  expect(audit.rows).toEqual([{ attributed: true }]);

  const exposed = [
    ...outputs,
    ...serverOutput.stdout,
    ...serverOutput.stderr,
    fixture.captured.text(),
  ].some((value) => value.includes(issued.token));
  expect(exposed, 'a helper boundary exposed the dynamically issued credential').toBe(false);
  const rawReceiptExposed = [
    ...outputs,
    ...serverOutput.stdout,
    ...serverOutput.stderr,
    fixture.captured.text(),
  ].some(
    (value) =>
      value.includes('vlt_opening_preview_1.') ||
      value.includes('vlt_transaction_preview_1.') ||
      value.includes('vlt_transfer_preview_1.') ||
      value.includes('vlt_correction_preview_1.'),
  );
  expect(rawReceiptExposed, 'a helper boundary exposed a raw preview receipt').toBe(false);
});

it('keeps the winning helper socket when concurrent servers contend for it', async () => {
  const copied = join(workspace, 'contenders', 'valtally');
  await cp(SKILL_DIRECTORY, copied, { recursive: true });
  const socketParent = join(workspace, 'contender-socket');
  await mkdir(socketParent, { mode: 0o700 });
  const socket = join(socketParent, 'helper.sock');
  const helper = join(copied, 'scripts/helper.ts');
  const token = 'synthetic-helper-token';
  const contenders = [0, 1].map(() => {
    const child = spawn(
      process.execPath,
      [
        helper,
        'serve',
        '--base-url',
        'http://127.0.0.1:1',
        '--space-id',
        randomUUID(),
        '--socket',
        socket,
        '--token-fd',
        '3',
      ],
      { env: { LANG: 'C' }, stdio: ['ignore', 'pipe', 'pipe', 'pipe'] },
    );
    const output = collect(child);
    const input = child.stdio[3] as Writable;
    input.on('error', () => undefined);
    input.end(token);
    return { child, output };
  });
  try {
    const lines = await Promise.all(
      contenders.map(({ child, output }) => waitForLine(child, output.stdout)),
    );
    const results = lines.map((line) => JSON.parse(line) as { ok?: boolean });
    expect(results.filter((result) => result.ok === true)).toHaveLength(1);
    const winnerIndex = results.findIndex((result) => result.ok === true);
    const loserIndex = winnerIndex === 0 ? 1 : 0;
    await waitForClose(contenders[loserIndex]?.child as ChildProcess);
    expect((await lstat(socket)).isSocket()).toBe(true);

    const stop = await runClient(helper, ['stop', '--socket', socket]);
    expect(stop.code).toBe(0);
    await waitForClose(contenders[winnerIndex]?.child as ChildProcess);
  } finally {
    for (const { child } of contenders) {
      if (child.exitCode === null) child.kill('SIGTERM');
    }
  }
});

it('analyzes only startup-selected synthetic files and compares public structure with zero producer effects', async () => {
  const owner = await ownerWithSpace();
  const limited = await issue(owner, ['space:read']);
  const complete = await issue(owner, [
    'space:read',
    'accounts:read',
    'configuration:read',
    'imports:read',
    'imports:stage',
  ]);
  const accountResponse = await request({
    method: 'POST',
    url: `/api/v1/spaces/${owner.spaceId}/accounts`,
    cookies: { [SESSION_COOKIE]: owner.session, [CSRF_COOKIE]: owner.csrfCookie },
    headers: { origin: ORIGIN, [CSRF_HEADER]: owner.csrf, 'idempotency-key': randomUUID() },
    payload: {
      name: 'Synthetic lunar wallet',
      account_type: 'generic',
      accounting_role: 'asset',
      asset_policy: { kind: 'single_asset', asset: { id: owner.assetId } },
    },
  });
  expect(accountResponse.statusCode).toBe(201);
  const methods: string[] = [];
  await fixture.server.listen({ host: '127.0.0.1', port: 0 });
  const address = fixture.server.server.address() as AddressInfo;
  helperProxy = createHttpServer((incoming, outgoing) => {
    methods.push(incoming.method ?? '');
    const upstream = requestHttp(
      {
        hostname: '127.0.0.1',
        port: address.port,
        method: incoming.method,
        path: incoming.url,
        headers: incoming.headers,
      },
      (response) => {
        outgoing.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(outgoing);
      },
    );
    upstream.once('error', () => outgoing.destroy());
    incoming.pipe(upstream);
  });
  await new Promise<void>((resolve) => helperProxy?.listen(0, '127.0.0.1', resolve));
  const proxyAddress = helperProxy.address() as AddressInfo;
  const copied = await installSkill();
  const helper = join(copied, 'scripts/helper.ts');
  const socket = join(workspace, 'helper.sock');
  const selected = join(workspace, 'invented-selected.csv');
  const unselected = join(workspace, 'invented-unselected.csv');
  const header =
    'дата;счет откуда;счет куда;тип операции;сумма в валюте по умолчанию;валюта по умолчанию;сумма в валюте счета откуда;валюта счета откуда;курс обмена;сумма в валюте счета куда;валюта счета куда;комментарий;тэг;категория;системная категория';
  const row =
    '02-03-2024;Synthetic lunar wallet;;расход;2,50;EUR;2,50;EUR;;;;Invented note;Single tag;Synthetic category;Imported system';
  const bytes = Buffer.from(
    `\ufeff${header}\r\n${row.replace('Invented note', 'x'.repeat(40000))}\r\n${row.replace('Invented note', 'x'.repeat(40000))}\r\n`,
  );
  await writeFile(selected, bytes, { mode: 0o400 });
  await writeFile(unselected, 'MUST NOT READ', { mode: 0o400 });
  const safe = (...values: string[]) => {
    expect({
      pat: values.some((value) => value.includes(limited.token) || value.includes(complete.token)),
      receipt: values.some((value) =>
        /vlt_(?:opening|transaction|transfer)_preview_1\./.test(value),
      ),
    }).toEqual({ pat: false, receipt: false });
  };
  const snapshot = async () =>
    withSuperuser(database.superuserUrl, async (client) => {
      const result: Record<string, string> = {};
      // Digests include every column, so an update is observable as well as an insert.
      for (const table of [
        'assets',
        'accounts',
        'categories',
        'category_backing_accounts',
        'trading_accounts',
        'journal_entries',
        'journal_entry_revisions',
        'postings',
        'ledger_versions',
        'mutation_results',
        'audit_events',
        'space_event_sequences',
        'outbox_events',
      ]) {
        const rows = await client.query<{ digest: string }>(
          `SELECT md5(coalesce(string_agg(row_to_json(t)::text, '' ORDER BY row_to_json(t)::text), '')) AS digest FROM public.${table} t`,
        );
        result[table] = rows.rows[0]!.digest;
      }
      return result;
    });
  const before = await snapshot();
  const start = async (token: string, paths = [selected]) => {
    helperServer = spawn(
      process.execPath,
      [
        helper,
        'serve',
        '--base-url',
        `http://127.0.0.1:${String(proxyAddress.port)}`,
        '--space-id',
        owner.spaceId,
        '--socket',
        socket,
        '--token-fd',
        '3',
        '--sources',
        JSON.stringify(paths),
      ],
      { cwd: workspace, env: { LANG: 'C' }, stdio: ['ignore', 'pipe', 'pipe', 'pipe'] },
    );
    const output = collect(helperServer);
    (helperServer.stdio[3] as Writable).end(token);
    const line = await waitForLine(helperServer, output.stdout);
    safe(line, ...output.stderr, ...helperServer.spawnargs);
    // Boolean-only projection even if startup unexpectedly returns a credential.
    expect({ ready: (JSON.parse(line) as { state?: unknown }).state === 'serving' }).toEqual({
      ready: true,
    });
    return output;
  };
  const invoke = async (args: readonly string[], input?: Readonly<Record<string, unknown>>) => {
    const outcome = await runClient(helper, [...args, '--socket', socket], input);
    safe(outcome.stdout, outcome.stderr, fixture.captured.text());
    expect(Buffer.byteLength(outcome.stdout) <= 1024 * 1024).toBe(true);
    expect(outcome.stderr === '').toBe(true);
    return JSON.parse(outcome.stdout) as {
      ok?: boolean;
      error?: { code?: string; status?: number };
      data?: Record<string, unknown>;
    };
  };
  const firstOutput = await start(limited.token);
  expect((await invoke(['status'])).ok).toBe(true);
  const denied = await invoke(['list-accounts']);
  expect({ ok: denied.ok, status: denied.error?.status, code: denied.error?.code }).toEqual({
    ok: false,
    status: 403,
    code: 'insufficient_scope',
  });
  const local = await invoke(['source-candidates', '--file-handle', 'f1', '--limit', '1']);
  expect({
    ok: local.ok,
    count: (local.data?.['items'] as unknown[] | undefined)?.length,
    next: local.data?.['next_offset'],
  }).toEqual({ ok: true, count: 1, next: 1 });
  expect((await invoke(['stop'])).ok).toBe(true);
  await waitForClose(helperServer!);
  safe(...firstOutput.stdout, ...firstOutput.stderr);
  // Recovery requires an owner-issued token with the required read scopes, then a new session.
  const secondOutput = await start(complete.token);
  const current = await invoke(['list-accounts']);
  const accounts = current.data?.['accounts'] as
    { name?: string; asset_policy?: { asset?: { id?: string } } }[] | undefined;
  expect({ ok: current.ok, names: accounts?.map((account) => account.name) }).toEqual({
    ok: true,
    names: ['Synthetic lunar wallet'],
  });
  expect({ embedded_asset: accounts?.[0]?.asset_policy?.asset?.id === owner.assetId }).toEqual({
    embedded_asset: true,
  });
  const status = await invoke(['status']);
  expect({
    base_asset: (status.data?.['base_asset'] as { id?: string } | undefined)?.id === owner.assetId,
  }).toEqual({ base_asset: true });
  expect((await invoke(['list-categories'])).ok).toBe(true);
  const analysis = await invoke(['source-analysis', '--limit', '2']);
  expect({
    approved: analysis.data?.['approved_mappings'],
    count: (analysis.data?.['items'] as unknown[] | undefined)?.length,
    next: analysis.data?.['next_offset'],
  }).toEqual({ approved: false, count: 2, next: 2 });
  const largePage = await invoke(['source-candidates', '--file-handle', 'f1']);
  expect({
    exceeds_old_transport: Buffer.byteLength(JSON.stringify(largePage)) > 65536,
    count: (largePage.data?.['items'] as unknown[] | undefined)?.length,
  }).toEqual({ exceeds_old_transport: true, count: 2 });
  const analysisTail = await invoke(['source-analysis', '--offset', '2']);
  expect({ complete: analysisTail.data?.['next_offset'] === null }).toEqual({ complete: true });
  const page = await invoke([
    'source-candidates',
    '--file-handle',
    'f1',
    '--offset',
    '1',
    '--limit',
    '1',
  ]);
  const item = (
    page.data?.['items'] as
      { record?: number; source_account?: string; source_quantity?: string }[] | undefined
  )?.[0];
  expect({
    record: item?.record,
    account_matches: item?.source_account === accounts?.[0]?.name,
    quantity: item?.source_quantity,
    next: page.data?.['next_offset'],
  }).toEqual({ record: 2, account_matches: true, quantity: '2.5', next: null });
  const missing = await invoke(['source-candidates', '--file-handle', 'f2']);
  expect({ ok: missing.ok, code: missing.error?.code }).toEqual({
    ok: false,
    code: 'source_unknown_handle',
  });
  const traversal = await invoke(['source-candidates', '--file-handle', unselected]);
  expect({ ok: traversal.ok, code: traversal.error?.code }).toEqual({
    ok: false,
    code: 'invalid_protocol',
  });
  expect(methods.every((method) => method === 'GET')).toBe(true);
  const createdDraft = await invoke(['create-import'], { command_id: randomUUID() });
  expect(createdDraft.ok).toBe(true);
  let draft = createdDraft.data!;
  const draft_id = draft['id'];
  for (const offset of [0, 1]) {
    const command = { command_id: randomUUID(), draft_id, etag: draft['etag'], offset };
    const appended = await invoke(['append-import'], command);
    expect(appended.ok).toBe(true);
    draft = appended.data!;
    expect((await invoke(['append-import'], command)).data?.['etag'] === draft['etag']).toBe(true);
  }
  const candidatePage = await invoke(['import-candidates'], { draft_id, offset: 0 });
  expect(candidatePage.ok).toBe(true);
  expect(candidatePage.data?.['next_offset']).toBe(1);
  const finalized = await invoke(['finalize-import'], {
    command_id: randomUUID(),
    draft_id,
    etag: draft['etag'],
  });
  expect(finalized.ok).toBe(true);
  draft = finalized.data!;
  const proposals = await invoke(['import-proposals'], { draft_id, offset: 0 });
  expect(proposals.ok).toBe(true);
  const suggested = proposals.data?.['proposals'] as {
    id: string;
    kind: string;
    decision: unknown;
  }[];
  expect(suggested.every((item) => item.decision === null)).toBe(true);
  const tag = suggested.find((item) => item.kind === 'tag');
  for (const decision of [{ kind: 'new_tag', name: 'Single tag', confirm_warnings: false }, null]) {
    const revised = await invoke(['revise-import'], {
      command_id: randomUUID(),
      draft_id,
      etag: draft['etag'],
      proposal_id: tag?.id,
      decision,
    });
    expect(revised.ok).toBe(true);
    draft = revised.data!;
  }
  expect(
    (await invoke(['cancel-import'], { command_id: randomUUID(), draft_id, etag: draft['etag'] }))
      .ok,
  ).toBe(true);
  expect((await invoke(['stop'])).ok).toBe(true);
  await waitForClose(helperServer!);
  safe(...secondOutput.stdout, ...secondOutput.stderr, fixture.captured.text());
  expect(methods.includes('GET') && methods.includes('POST')).toBe(true);
  expect(await snapshot()).toEqual(before);
  expect((await readFile(selected)).equals(bytes)).toBe(true);
  expect((await readFile(unselected, 'utf8')) === 'MUST NOT READ').toBe(true);
  // Even startup parser failures are projected only after boolean secret checks.
  const malformed = join(workspace, 'invented-malformed.csv');
  await writeFile(malformed, `${header}\ninvalid;vlt_opening_preview_1.synthetic-canary\n`);
  helperServer = spawn(
    process.execPath,
    [
      helper,
      'serve',
      '--base-url',
      `http://127.0.0.1:${String(proxyAddress.port)}`,
      '--space-id',
      owner.spaceId,
      '--socket',
      socket,
      '--token-fd',
      '3',
      '--sources',
      JSON.stringify([malformed]),
    ],
    { cwd: workspace, env: { LANG: 'C' }, stdio: ['ignore', 'pipe', 'pipe', 'pipe'] },
  );
  const failedOutput = collect(helperServer);
  (helperServer.stdio[3] as Writable).end(complete.token);
  await waitForClose(helperServer);
  safe(...failedOutput.stdout, ...failedOutput.stderr, fixture.captured.text());
  const failed = JSON.parse(failedOutput.stdout.join('')) as {
    ok?: boolean;
    error?: { code?: string; file_handle?: string; record?: number };
  };
  expect({
    ok: failed.ok,
    code: failed.error?.code,
    handle: failed.error?.file_handle,
    record: failed.error?.record,
    stderr_empty: failedOutput.stderr.length === 0,
  }).toEqual({
    ok: false,
    code: 'source_field_count',
    handle: 'f1',
    record: 1,
    stderr_empty: true,
  });
  expect(await snapshot()).toEqual(before);
  expect(methods.every((method) => method === 'GET' || method === 'POST')).toBe(true);
});

it.each(['http deadline', 'local delivery', 'local revoked', 'long comments'] as const)(
  'copied import helper preserves bounded pages and exact recovery: %s',
  async (scenario) => {
    const owner = await ownerWithSpace();
    const credential = await issue(owner, [
      'space:read',
      'imports:stage',
      'imports:read',
      'imports:commit',
      'accounts:read',
      'accounts:write',
      'transactions:read',
      'transactions:write',
      'configuration:read',
      'configuration:write',
    ]);
    const copied = await installSkill();
    const helper = join(copied, 'scripts/helper.ts'),
      socket = join(workspace, 'promotion.sock');
    const source = join(workspace, 'synthetic-promotion.csv');
    const header =
      'дата;счет откуда;счет куда;тип операции;сумма в валюте по умолчанию;валюта по умолчанию;сумма в валюте счета откуда;валюта счета откуда;курс обмена;сумма в валюте счета куда;валюта счета куда;комментарий;тэг;категория;системная категория';
    const longComment = 'x'.repeat(40000);
    const totalRows = scenario === 'long comments' ? 100 : 1;
    const sourceRows = Array.from({ length: totalRows }, (_, index) =>
      index >= 50
        ? `02-03-2024;Synthetic promotion wallet;Synthetic destination;перевод со счёта;2,50;EUR;2,50;EUR;;;;${longComment};;Synthetic transfer;`
        : `02-03-2024;Synthetic promotion wallet;;расход;2,50;EUR;2,50;EUR;;;;${scenario === 'long comments' ? longComment : 'Synthetic note'};;Synthetic category;Synthetic category`,
    );
    await writeFile(source, `${header}\n${sourceRows.join('\n')}\n`, { mode: 0o400 });
    let localCaller: Socket | undefined;
    let releaseUpstream: (() => void) | undefined;
    const upstreamDelivered = new Promise<void>((resolve) => {
      releaseUpstream = resolve;
    });
    await fixture.server.listen({ host: '127.0.0.1', port: 0 });
    const address = fixture.server.server.address() as AddressInfo;
    let drop = scenario !== 'long comments';
    let dropPreview = scenario === 'long comments';
    helperProxy = createHttpServer((incoming, outgoing) => {
      const upstream = requestHttp(
        {
          hostname: '127.0.0.1',
          port: address.port,
          method: incoming.method,
          path: incoming.url,
          headers: incoming.headers,
        },
        (response) => {
          if (dropPreview && incoming.url?.endsWith('/promotion/preview')) {
            dropPreview = false;
            response.resume();
            response.once('end', () => outgoing.destroy());
            return;
          }
          if (drop && incoming.url?.endsWith('/promotion/commit')) {
            drop = false;
            if (scenario.startsWith('local ')) {
              const chunks: Buffer[] = [];
              response.on('data', (chunk: Buffer) => chunks.push(chunk));
              response.once('end', () => {
                localCaller!.once('close', () => {
                  outgoing.writeHead(response.statusCode ?? 502, response.headers);
                  outgoing.end(Buffer.concat(chunks), () => releaseUpstream?.());
                });
                localCaller!.destroy();
              });
              return;
            }
            response.resume();
            response.once('end', () => {
              const timer = setTimeout(() => outgoing.destroy(), 31000);
              outgoing.once('close', () => clearTimeout(timer));
            });
          } else {
            outgoing.writeHead(response.statusCode ?? 502, response.headers);
            response.pipe(outgoing);
          }
        },
      );
      upstream.once('error', () => outgoing.destroy());
      incoming.pipe(upstream);
    });
    await new Promise<void>((resolve) => helperProxy?.listen(0, '127.0.0.1', resolve));
    const proxyAddress = helperProxy.address() as AddressInfo;
    helperServer = spawn(
      process.execPath,
      [
        helper,
        'serve',
        '--base-url',
        `http://127.0.0.1:${String(proxyAddress.port)}`,
        '--space-id',
        owner.spaceId,
        '--socket',
        socket,
        '--token-fd',
        '3',
        '--sources',
        JSON.stringify([source]),
      ],
      { cwd: workspace, env: { LANG: 'C' }, stdio: ['ignore', 'pipe', 'pipe', 'pipe'] },
    );
    const output = collect(helperServer);
    (helperServer.stdio[3] as Writable).end(credential.token);
    const safe = (...values: string[]) => {
      const exposed = values.some(
        (value) =>
          value.includes(credential.token) ||
          /vlt_(?:opening|transaction|transfer|import)_preview_1\./.test(value),
      );
      if (exposed) throw new Error('synthetic helper secret boundary failed');
    };
    const line = await waitForLine(helperServer, output.stdout);
    safe(line, ...output.stderr);
    const invoke = async (
      command: string,
      input?: Record<string, unknown>,
      args: readonly string[] = [],
    ) => {
      const result = await runClient(helper, [command, '--socket', socket, ...args], input);
      expect(Buffer.byteLength(result.stdout) <= 1048576).toBe(true);
      safe(result.stdout, result.stderr, fixture.captured.text());
      const data: unknown = JSON.parse(result.stdout);
      if (typeof data !== 'object' || data === null)
        throw new Error('synthetic helper result shape failed');
      return data as { ok: boolean; data?: Record<string, unknown>; error?: { code: string } };
    };
    let staged = await invoke('create-import', { command_id: randomUUID() });
    if (!staged.ok)
      throw new Error(`synthetic copied import create failed: ${staged.error?.code ?? 'unknown'}`);
    let draft = staged.data!;
    const draft_id = draft['id'];
    while (Number(draft['received_count']) < totalRows) {
      staged = await invoke('append-import', {
        command_id: randomUUID(),
        draft_id,
        etag: draft['etag'],
        offset: Number(draft['received_count']),
      });
      if (!staged.ok) throw new Error('synthetic copied import append failed');
      draft = staged.data!;
    }
    staged = await invoke('finalize-import', {
      command_id: randomUUID(),
      draft_id,
      etag: draft['etag'],
    });
    if (!staged.ok) throw new Error('synthetic copied import finalize failed');
    draft = staged.data!;
    const page = await invoke('import-proposals', { draft_id, offset: 0 });
    const proposals = page.data?.['proposals'] as { id: string; kind: string }[];
    for (const proposal of proposals) {
      const decision =
        proposal.kind === 'asset'
          ? { kind: 'existing_asset', id: owner.assetId, confirm_warnings: true }
          : proposal.kind === 'account'
            ? {
                kind: 'new_account',
                name: `Synthetic copied wallet ${proposal.id}`,
                role: 'asset',
                opening: { mode: 'amount', quantity: '0', effective_date: '2020-01-01' },
                confirm_warnings: true,
              }
            : { kind: 'new_category', name: 'Synthetic copied category', confirm_warnings: true };
      staged = await invoke('revise-import', {
        command_id: randomUUID(),
        draft_id,
        etag: draft['etag'],
        proposal_id: proposal.id,
        decision,
      });
      if (!staged.ok) throw new Error('synthetic copied import decision failed');
      draft = staged.data!;
    }
    const command = { command_id: randomUUID(), draft_id, etag: draft['etag'] };
    if (scenario === 'long comments') {
      const unavailable = await invoke('preview-import', { ...command, offset: 0 });
      expect(unavailable.ok).toBe(false);
      expect(unavailable.error?.code).toBe('promotion_preview_unavailable');
    }
    const preview = await invoke('preview-import', { ...command, offset: 0 });
    expect(preview.ok).toBe(true);
    expect(Object.hasOwn(preview.data ?? {}, 'receipt')).toBe(false);
    const superseded = preview.data?.['receipt_handle'];
    let nextPage = await invoke('preview-import', { ...command, offset: 0 });
    let previewRows = 0,
      previewPages = 0;
    for (;;) {
      expect(nextPage.ok).toBe(true);
      const consequences = nextPage.data?.['consequences'] as { comment: string | null }[];
      previewRows += consequences.length;
      previewPages++;
      if (scenario === 'long comments')
        expect(consequences.every((row) => row.comment === longComment)).toBe(true);
      const offset = nextPage.data?.['next_offset'];
      if (offset === null) break;
      nextPage = await invoke('preview-import', { ...command, offset });
    }
    expect(previewRows).toBe(totalRows);
    if (scenario === 'long comments') expect(previewPages > 1).toBe(true);
    expect(nextPage.ok).toBe(true);
    const receipt_handle = nextPage.data?.['receipt_handle'];
    if (typeof receipt_handle !== 'string')
      throw new Error('synthetic opaque import handle missing');
    const supersededAttempt = await invoke('commit-import', {
      ...command,
      receipt_handle: superseded,
    });
    expect(supersededAttempt.ok).toBe(false);
    expect(supersededAttempt.error?.code).toBe('receipt_handle_unknown');
    const input = { ...command, receipt_handle };
    if (scenario.startsWith('local ')) {
      localCaller = createConnection(socket);
      localCaller.once('connect', () =>
        localCaller!.end(`${JSON.stringify({ command: 'commit-import', ...input })}\n`),
      );
      localCaller.on('error', () => {});
      await upstreamDelivered;
      const gone = await invoke('get-import', { draft_id });
      expect(gone.ok).toBe(false);
    } else if (scenario === 'http deadline') {
      const started = performance.now();
      const lost = await invoke('commit-import', input);
      const elapsedMs = Math.round(performance.now() - started);
      expect(elapsedMs >= 29000 && elapsedMs < 32000).toBe(true);
      console.info(
        JSON.stringify({
          checkpoint: 'copied-helper-late-response',
          elapsedMs,
          outcome: 'indeterminate',
          realSourceAcceptance: false,
        }),
      );
      expect(lost.ok).toBe(false);
      expect(lost.error?.code).toBe('promotion_indeterminate');
    }
    const changed = await invoke('commit-import', { ...input, command_id: randomUUID() });
    expect(changed.ok).toBe(false);
    expect(changed.error?.code).toBe('receipt_binding_changed');
    if (scenario === 'local revoked') {
      const revoked = await request({
        method: 'DELETE',
        url: `/api/v1/spaces/${owner.spaceId}/personal-access-tokens/${credential.personal_access_token.id}`,
        cookies: { [SESSION_COOKIE]: owner.session, [CSRF_COOKIE]: owner.csrfCookie },
        headers: { origin: ORIGIN, [CSRF_HEADER]: owner.csrf },
      });
      expect(revoked.statusCode).toBe(204);
      const denied = await invoke('commit-import', input);
      expect(denied.ok).toBe(false);
      expect(denied.error?.code).toBe('authentication_required');
      expect(denied.data === undefined).toBe(true);
      expect(
        (await invoke('cancel-preview', undefined, ['--receipt-handle', receipt_handle])).ok,
      ).toBe(true);
      expect((await invoke('commit-import', input)).error?.code).toBe('receipt_handle_unknown');
      expect((await invoke('stop')).ok).toBe(true);
      await waitForClose(helperServer);
      safe(...output.stdout, ...output.stderr, fixture.captured.text());
      return;
    }
    const recovered = await invoke('commit-import', input);
    expect(recovered.ok).toBe(true);
    expect(recovered.data?.['replayed']).toBe(scenario !== 'long comments');
    if (scenario === 'long comments') {
      for (const kind of ['transactions', 'transfers'] as const) {
        let cursor: string | null = null;
        let count = 0,
          pages = 0;
        do {
          const result = await invoke(`list-${kind}`, undefined, [
            '--limit',
            '200',
            ...(cursor === null ? [] : ['--cursor', cursor]),
          ]);
          expect(result.ok).toBe(true);
          const rows = result.data?.[kind] as { comment: string }[];
          expect(rows.every((row) => row.comment === longComment)).toBe(true);
          count += rows.length;
          pages++;
          cursor = result.data?.['next_cursor'] as string | null;
        } while (cursor !== null);
        expect(count).toBe(50);
        expect(pages > 1).toBe(true);
      }
      console.info(
        JSON.stringify({
          checkpoint: 'copied-long-comments',
          previewRows,
          previewPages,
          transactions: 50,
          transfers: 50,
          realSourceAcceptance: false,
        }),
      );
    }
    const consumed = await invoke('commit-import', input);
    expect(consumed.ok).toBe(false);
    expect(consumed.error?.code).toBe('receipt_handle_unknown');
    expect((await invoke('list-transactions')).ok).toBe(true);
    expect((await invoke('get-overview')).ok).toBe(true);
    expect((await invoke('stop')).ok).toBe(true);
    await waitForClose(helperServer);
    safe(...output.stdout, ...output.stderr, fixture.captured.text());
  },
);
