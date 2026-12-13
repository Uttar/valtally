import {
  signPreviewReceipt,
  type PreviewReceiptCodec,
} from '../../src/commands/preview-receipt.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { createAssetsService, type AssetDefinition } from '../../src/assets/service.js';
import { withTenantContext } from '../../src/tenancy.js';
import { readFile } from 'node:fs/promises';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import { refreshSetupAuthority } from '../../src/access/setup-authority.js';
import { createMigrationDatabase, sqlstateOf } from '../../src/database.js';
import { CSRF_HEADER } from '../../src/http/cookies.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import { createTestDatabase, withSuperuser, type TestDatabase } from './helpers/postgres.js';
import { startTestServer, type TestServerFixture } from './helpers/server.js';
import type { ImportMetadata, ImportDecision, ImportFile } from '../../src/ingestion/contracts.js';
import type { ImportProposal, StagedCandidate } from '../../src/ingestion/candidate.js';

let database: TestDatabase;
let syntheticMasterKey: Buffer;
let fixture: TestServerFixture;
let jar: Record<string, string>;
let csrf: string;
let spaceId: string;
let stagePat: string;
let readPat: string;
const host = 'valtally.test';
const origin = 'https://valtally.test';
function json<T>(response: LightMyRequestResponse): T {
  try {
    return response.json<T>();
  } catch {
    throw new Error('synthetic response was not JSON');
  }
}
function request(options: InjectOptions) {
  return fixture.server.inject({ ...options, headers: { host, ...options.headers } });
}
function owner(options: InjectOptions) {
  return request({
    ...options,
    cookies: jar,
    headers: { origin, [CSRF_HEADER]: csrf, ...options.headers },
  });
}
function pat(token: string, options: InjectOptions) {
  return request({ ...options, headers: { authorization: `Bearer ${token}`, ...options.headers } });
}
function url(id = '', suffix = '') {
  return `/api/v1/spaces/${spaceId}/imports${id === '' ? '' : `/${id}`}${suffix}`;
}
const candidate: StagedCandidate = {
  file_handle: 'f1',
  file_sha256: 'a'.repeat(64),
  record: 1,
  effective_date: '2020-01-01',
  operation: 'expense',
  source_account: 'Synthetic staged account',
  source_currency: 'EUR',
  source_quantity: '1.23',
  destination: null,
  category: { name: 'Synthetic category', direction: 'expense' },
  tag: 'Single; synthetic tag',
  merchant: 'Synthetic staged shop',
  comment: 'SYNTHETIC-STAGING-PRIVATE-MARKER',
  provenance: {
    reporting_quantity: '1.23',
    reporting_currency: 'EUR',
    advisory_rate: null,
    source_precision: 2,
    comparison_precision: 2,
    system_category: 'Synthetic source category',
    transfer_category: null,
  },
  warnings: [],
};
const files = [{ file_handle: 'f1', file_sha256: 'a'.repeat(64), row_count: 2, bytes: 500 }];
beforeEach(async () => {
  try {
    database = await createTestDatabase();
    const migration = createMigrationDatabase(database.migrationUrl, { error() {} });
    try {
      await migrateToLatest(
        migration.db,
        await loadMigrationCatalog(productionMigrationsDirectory()),
      );
    } finally {
      await migration.close();
    }
    syntheticMasterKey = randomBytes(32);
    fixture = await startTestServer({ database, appMasterKey: syntheticMasterKey });
    const opened = await request({ url: '/api/v1/auth/session' });
    await refreshSetupAuthority(fixture.runtime.db, fixture.setupSecretPath);
    const secret = (await readFile(fixture.setupSecretPath, 'utf8')).trim();
    const created = await request({
      method: 'POST',
      url: '/api/v1/setup/owner',
      headers: { origin, [CSRF_HEADER]: json<{ csrf_token: string }>(opened).csrf_token },
      cookies: Object.fromEntries(opened.cookies.map((item) => [item.name, item.value])),
      payload: { username: 'owner', password: 'synthetic-owner-passphrase', setup_secret: secret },
    });
    expect(created.statusCode).toBe(201);
    jar = Object.fromEntries(created.cookies.map((item) => [item.name, item.value]));
    csrf = json<{ csrf_token: string }>(created).csrf_token;
    const space = await owner({
      method: 'POST',
      url: '/api/v1/spaces',
      payload: {
        name: 'Synthetic staging space',
        timezone: 'UTC',
        default_locale: 'en',
        base_asset: { code: 'EUR' },
      },
    });
    expect(space.statusCode).toBe(201);
    spaceId = json<{ id: string }>(space).id;
    const issue = async (scopes: readonly string[]) => {
      const response = await owner({
        method: 'POST',
        url: `/api/v1/spaces/${spaceId}/personal-access-tokens`,
        payload: { scopes },
      });
      expect(response.statusCode).toBe(201);
      return json<{ token: string }>(response).token;
    };
    stagePat = await issue(['imports:stage']);
    readPat = await issue(['imports:read']);
  } catch {
    throw new Error('synthetic staging setup failed');
  }
});
afterEach(async () => {
  try {
    await fixture?.close();
    syntheticMasterKey?.fill(0);
    await database?.drop();
  } catch {
    throw new Error('synthetic staging cleanup failed');
  }
});
async function financialSnapshot() {
  return withSuperuser(database.superuserUrl, async (client) => {
    const digests: Record<string, string> = {};
    for (const table of [
      'assets',
      'accounts',
      'categories',
      'tags',
      'category_backing_accounts',
      'trading_accounts',
      'journal_entries',
      'journal_entry_revisions',
      'journal_revision_tags',
      'postings',
      'mutation_results',
      'audit_events',
      'outbox_events',
      'ledger_versions',
      'space_event_sequences',
      'import_results',
      'import_source_links',
      'import_resource_mappings',
    ]) {
      const result = await client.query<{ digest: string }>(
        `SELECT md5(coalesce(string_agg(row_to_json(t)::text,'' ORDER BY row_to_json(t)::text),'')) AS digest FROM public.${table} t`,
      );
      digests[table] = result.rows[0]?.digest ?? 'missing';
    }
    return digests;
  });
}
async function createDraft(key = 'synthetic-create'): Promise<ImportMetadata> {
  const response = await pat(stagePat, {
    method: 'POST',
    url: url(),
    headers: { 'idempotency-key': key },
    payload: { files },
  });
  expect(response.statusCode).toBe(201);
  const value = json<ImportMetadata>(response);
  expect(response.headers.etag === value.etag).toBe(true);
  return value;
}
async function mutate(
  draft: ImportMetadata,
  action: string,
  key: string,
  payload: Readonly<Record<string, unknown>> = {},
) {
  return pat(stagePat, {
    method: 'POST',
    url: url(draft.id, `/${action}`),
    headers: { 'idempotency-key': key, 'if-match': draft.etag },
    payload,
  });
}

it('stages, resolves, corrects and cancels with strong versions, safe replay and zero financial effects', async () => {
  const before = await financialSnapshot();
  const duplicateFiles = await pat(stagePat, {
    method: 'POST',
    url: url(),
    headers: { 'idempotency-key': 'duplicate-files' },
    payload: { files: [files[0], { ...files[0], file_handle: 'f2' }] },
  });
  expect(duplicateFiles.statusCode).toBe(422);
  let draft = await createDraft();
  expect(draft.created_via).toBe('api');
  expect(draft.created_at).toEqual(expect.any(String));
  expect(Number.isNaN(Date.parse(draft.created_at!))).toBe(false);
  expect(draft.file_count).toBe(1);
  const repeated = await createDraft();
  expect(repeated.id === draft.id).toBe(true);
  const stageRead = await pat(stagePat, { url: url(draft.id) });
  expect(stageRead.statusCode).toBe(403);
  const readWrite = await pat(readPat, {
    method: 'POST',
    url: url(draft.id, '/finalize'),
    headers: { 'idempotency-key': 'read-denied', 'if-match': draft.etag },
    payload: {},
  });
  expect(readWrite.statusCode).toBe(403);
  const missingTag = await pat(stagePat, {
    method: 'POST',
    url: url(draft.id, '/finalize'),
    headers: { 'idempotency-key': 'missing-tag' },
    payload: {},
  });
  expect(missingTag.statusCode).toBe(428);
  const appended = await mutate(draft, 'candidates', 'append-first', {
    offset: 0,
    candidates: [candidate],
  });
  expect(appended.statusCode).toBe(200);
  const first = json<ImportMetadata>(appended);
  const replay = await mutate(draft, 'candidates', 'append-first', {
    offset: 0,
    candidates: [candidate],
  });
  expect(replay.statusCode).toBe(200);
  expect(json<ImportMetadata>(replay).etag === first.etag).toBe(true);
  const changed = await mutate(draft, 'candidates', 'append-first', {
    offset: 0,
    candidates: [{ ...candidate, source_quantity: '2' }],
  });
  expect(changed.statusCode).toBe(409);
  const stale = await mutate(draft, 'candidates', 'append-stale', {
    offset: 1,
    candidates: [{ ...candidate, record: 2 }],
  });
  expect(stale.statusCode).toBe(412);
  draft = first;
  const discontinuous = await mutate(draft, 'candidates', 'append-wrong-identity', {
    offset: 1,
    candidates: [{ ...candidate, record: 1 }],
  });
  expect(discontinuous.statusCode).toBe(422);
  const wrongFile = await mutate(draft, 'candidates', 'append-wrong-file', {
    offset: 1,
    candidates: [{ ...candidate, record: 2, file_sha256: 'b'.repeat(64) }],
  });
  expect(wrongFile.statusCode).toBe(422);
  const complete = await mutate(draft, 'candidates', 'append-second', {
    offset: 1,
    candidates: [{ ...candidate, record: 2 }],
  });
  expect(complete.statusCode).toBe(200);
  draft = json<ImportMetadata>(complete);
  const finalized = await mutate(draft, 'finalize', 'finalize');
  expect(finalized.statusCode).toBe(200);
  draft = json<ImportMetadata>(finalized);
  expect(draft.status).toBe('resolving');
  const page = await pat(readPat, { url: url(draft.id, '/proposals') });
  expect(page.statusCode).toBe(200);
  const proposals = json<{ proposals: ImportProposal[] }>(page).proposals;
  expect(proposals.length).toBe(4);
  for (const proposal of proposals) {
    let decision: ImportDecision;
    if (proposal.kind === 'asset')
      decision = {
        kind: 'new_asset',
        definition: {
          code: 'EUR',
          kind: 'fiat',
          decimalPlaces: 2,
          displayPrecision: 2,
          network: null,
          contractAddress: null,
        },
        confirm_warnings: false,
      };
    else if (proposal.kind === 'account')
      decision = {
        kind: 'new_account',
        name: 'Synthetic resolved account',
        role: 'liability',
        opening: { mode: 'amount', quantity: '0', effective_date: '2020-01-01' },
        confirm_warnings: false,
      };
    else if (proposal.kind === 'category')
      decision = {
        kind: 'new_category',
        name: 'Synthetic resolved category',
        confirm_warnings: false,
      };
    else decision = { kind: 'new_tag', name: 'Single; synthetic tag', confirm_warnings: false };
    if (proposal.kind === 'tag') {
      const malformedName = await mutate(draft, 'decisions', 'invalid-tag-text', {
        proposal_id: proposal.id,
        decision: { kind: 'new_tag', name: '\u0000', confirm_warnings: false },
      });
      expect(malformedName.statusCode).toBe(422);
    }
    const response = await mutate(draft, 'decisions', `decision-${proposal.id}`, {
      proposal_id: proposal.id,
      decision,
    });
    expect(response.statusCode).toBe(200);
    draft = json<ImportMetadata>(response);
  }
  expect(draft.status).toBe('ready');
  const old = draft;
  const cleared = await mutate(draft, 'decisions', 'clear-decision', {
    proposal_id: proposals[0]?.id,
    decision: null,
  });
  expect(cleared.statusCode).toBe(200);
  draft = json<ImportMetadata>(cleared);
  expect(draft.status).toBe('resolving');
  expect(draft.etag !== old.etag).toBe(true);
  expect((await mutate(old, 'cancel', 'stale-cancel')).statusCode).toBe(412);
  const cancelled = await mutate(draft, 'cancel', 'cancel');
  expect(cancelled.statusCode).toBe(200);
  expect(json<ImportMetadata>(cancelled).status).toBe('cancelled');
  const activeDrafts = json<{ drafts: ImportMetadata[] }>(await owner({ url: url() }));
  expect(activeDrafts.drafts.some((item) => item.id === draft.id)).toBe(false);
  expect((await mutate(old, 'cancel', 'stale-cancel')).statusCode).toBe(412);
  const replayedCancellation = await mutate(draft, 'cancel', 'cancel');
  expect(replayedCancellation.statusCode).toBe(200);
  expect(json<ImportMetadata>(replayedCancellation).status).toBe('cancelled');
  const counts = await withSuperuser(database.superuserUrl, async (client) => {
    const result = await client.query<{ empty: boolean }>(`SELECT
      NOT EXISTS(SELECT 1 FROM import_candidates) AND NOT EXISTS(SELECT 1 FROM import_proposals)
      AND NOT EXISTS(SELECT 1 FROM import_drafts WHERE files <> '[]'::jsonb) empty`);
    return result.rows[0]?.empty;
  });
  expect(counts).toBe(true);
  expect(await financialSnapshot()).toEqual(before);
  const logged = fixture.captured.text();
  expect(
    [stagePat, readPat, candidate.comment, candidate.file_sha256].some((value) =>
      logged.includes(value),
    ),
  ).toBe(false);
});

it('hides expiry without read mutations and blocks staging writes when cleanup fails', async () => {
  const before = await financialSnapshot();
  const draft = await createDraft();
  expect(
    (await mutate(draft, 'candidates', 'expiry-page', { offset: 0, candidates: [candidate] }))
      .statusCode,
  ).toBe(200);
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query("UPDATE import_drafts SET expires_at=now()-interval '1 second'");
    await client.query(
      "CREATE FUNCTION synthetic_cleanup_refusal() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic refusal'; END $$",
    );
    await client.query(
      'CREATE TRIGGER synthetic_cleanup_refusal BEFORE DELETE ON import_drafts FOR EACH ROW EXECUTE FUNCTION synthetic_cleanup_refusal()',
    );
  });
  expect((await pat(readPat, { url: url(draft.id) })).statusCode).toBe(404);
  const retained = await withSuperuser(database.superuserUrl, (client) =>
    client.query('SELECT id FROM import_candidates WHERE draft_id=$1', [draft.id]),
  );
  expect(retained.rowCount).toBe(1);
  expect((await mutate(draft, 'cancel', 'expiry-cleanup')).statusCode).toBe(500);
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query('DROP TRIGGER synthetic_cleanup_refusal ON import_drafts');
    await client.query('DROP FUNCTION synthetic_cleanup_refusal()');
  });
  expect((await mutate(draft, 'cancel', 'expiry-cleanup')).statusCode).toBe(404);
  const count = await withSuperuser(database.superuserUrl, async (client) => {
    const result = await client.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM import_candidates',
    );
    return result.rows[0]?.count;
  });
  expect(count).toBe('0');
  expect(await financialSnapshot()).toEqual(before);
});

it('keeps contiguous byte-bounded pages across append races and denies every missing scope', async () => {
  const before = await financialSnapshot();
  const created = await pat(stagePat, {
    method: 'POST',
    url: url(),
    headers: { 'idempotency-key': 'page-create' },
    payload: { files: [{ ...files[0], row_count: 201 }] },
  });
  expect(created.statusCode).toBe(201);
  let draft = json<ImportMetadata>(created);
  for (const suffix of ['', '/candidates', '/proposals'])
    expect((await pat(stagePat, { url: url(draft.id, suffix) })).statusCode).toBe(403);
  expect((await pat(stagePat, { url: url() })).statusCode).toBe(403);
  for (const action of ['candidates', 'decisions', 'finalize', 'fail', 'cancel']) {
    const payload =
      action === 'candidates'
        ? { offset: 0, candidates: [candidate] }
        : action === 'decisions'
          ? { proposal_id: draft.id, decision: null }
          : {};
    expect(
      (
        await pat(readPat, {
          method: 'POST',
          url: url(draft.id, `/${action}`),
          headers: { 'idempotency-key': `denied-${action}`, 'if-match': draft.etag },
          payload,
        })
      ).statusCode,
    ).toBe(403);
  }
  expect(
    (
      await pat(readPat, {
        method: 'POST',
        url: url(),
        headers: { 'idempotency-key': 'denied-create' },
        payload: { files },
      })
    ).statusCode,
  ).toBe(403);
  const rows = Array.from({ length: 200 }, (_, i) => ({ ...candidate, record: i + 1 }));
  const races = await Promise.all([
    mutate(draft, 'candidates', 'page-race', { offset: 0, candidates: rows }),
    mutate(draft, 'candidates', 'page-race', { offset: 0, candidates: rows }),
  ]);
  expect(races.some((response) => response.statusCode === 200)).toBe(true);
  expect(races.every((response) => [200, 409].includes(response.statusCode))).toBe(true);
  const recovered = await mutate(draft, 'candidates', 'page-race', { offset: 0, candidates: rows });
  expect(recovered.statusCode).toBe(200);
  draft = json<ImportMetadata>(recovered);
  const finished = await mutate(draft, 'candidates', 'page-final', {
    offset: 200,
    candidates: [{ ...candidate, record: 201 }],
  });
  expect(finished.statusCode).toBe(200);
  draft = json<ImportMetadata>(finished);
  let offset = 0,
    total = 0;
  do {
    const page = await pat(readPat, { url: url(draft.id, `/candidates?offset=${String(offset)}`) });
    expect(page.statusCode).toBe(200);
    expect(Buffer.byteLength(page.body) <= 65536).toBe(true);
    const data = json<{ etag: string; candidates: StagedCandidate[]; next_offset: number | null }>(
      page,
    );
    expect(data.etag === draft.etag).toBe(true);
    expect(data.candidates.length > 0 && data.candidates.length <= 200).toBe(true);
    expect(data.candidates.every((row, i) => row.record === offset + i + 1)).toBe(true);
    total += data.candidates.length;
    if (data.next_offset === null) break;
    expect(data.next_offset === total).toBe(true);
    offset = data.next_offset;
  } while (total < 201);
  expect(total).toBe(201);
  const weak = await mutate({ ...draft, etag: `W/${draft.etag}` }, 'fail', 'weak-fail');
  expect(weak.statusCode).toBe(412);
  const failed = await mutate(draft, 'fail', 'failed');
  expect(failed.statusCode).toBe(200);
  draft = json<ImportMetadata>(failed);
  expect(draft.status).toBe('failed');
  expect((await mutate(draft, 'cancel', 'cancel-failed')).statusCode).toBe(200);
  expect(await financialSnapshot()).toEqual(before);
});

it('purges on an authenticated scope-denied staging mutation without touching another space and enforces tenant storage', async () => {
  const draft = await createDraft();
  expect(
    (await mutate(draft, 'candidates', 'tenant-page', { offset: 0, candidates: [candidate] }))
      .statusCode,
  ).toBe(200);
  const otherSpace = randomUUID(),
    otherAsset = randomUUID();
  const actor = await withSuperuser(database.superuserUrl, async (client) => {
    const user = await client.query<{ id: string }>('SELECT id FROM users WHERE is_owner');
    const id = user.rows[0]!.id;
    await client.query('BEGIN');
    await client.query(
      "INSERT INTO assets(id,financial_space_id,code,kind,decimal_places,display_precision) VALUES($1,$2,'USD','fiat',2,2)",
      [otherAsset, otherSpace],
    );
    await client.query(
      "INSERT INTO financial_spaces(id,name,base_asset_id,timezone,default_locale,archived_at) VALUES($1,'Synthetic other space',$2,'UTC','en',now())",
      [otherSpace, otherAsset],
    );
    await client.query(
      'INSERT INTO financial_space_members(financial_space_id,user_id) VALUES($1,$2)',
      [otherSpace, id],
    );
    await client.query('COMMIT');
    return id;
  });
  const other = await owner({
    method: 'POST',
    url: `/api/v1/spaces/${otherSpace}/imports`,
    headers: { 'idempotency-key': 'other-create' },
    payload: { files },
  });
  expect(other.statusCode).toBe(201);
  const otherDraft = json<ImportMetadata>(other);
  expect(
    (
      await owner({
        method: 'POST',
        url: `/api/v1/spaces/${otherSpace}/imports/${otherDraft.id}/candidates`,
        headers: { 'idempotency-key': 'other-page', 'if-match': otherDraft.etag },
        payload: { offset: 0, candidates: [candidate] },
      })
    ).statusCode,
  ).toBe(200);
  const hidden = await withTenantContext(
    fixture.runtime.db,
    { actorId: actor, financialSpaceId: otherSpace },
    async (trx) => {
      const drafts = await trx
        .selectFrom('import_drafts')
        .select('id')
        .where('id', '=', draft.id)
        .execute();
      const rows = await trx
        .selectFrom('import_candidates')
        .select('id')
        .where('draft_id', '=', draft.id)
        .execute();
      return drafts.length + rows.length;
    },
  );
  expect(hidden).toBe(0);
  let compositeState = 'no_error';
  try {
    await withTenantContext(
      fixture.runtime.db,
      { actorId: actor, financialSpaceId: otherSpace },
      async (trx) => {
        await sql`INSERT INTO import_candidates(financial_space_id,draft_id,ordinal,candidate) VALUES(${otherSpace},${draft.id},1,'{}'::jsonb)`.execute(
          trx,
        );
      },
    );
  } catch (error) {
    compositeState = sqlstateOf(error);
  }
  expect(compositeState).toBe('23503');
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query(
      "UPDATE import_drafts SET expires_at=now()-interval '1 second' WHERE id IN ($1,$2)",
      [draft.id, otherDraft.id],
    );
  });
  expect((await pat(stagePat, { url: url(draft.id) })).statusCode).toBe(403);
  const retained = await withSuperuser(database.superuserUrl, (client) =>
    client.query('SELECT id FROM import_candidates WHERE draft_id=$1', [draft.id]),
  );
  expect(retained.rowCount).toBe(1);
  expect(
    (
      await pat(readPat, {
        method: 'POST',
        url: url(draft.id, '/cancel'),
        headers: { 'idempotency-key': 'denied-cleanup', 'if-match': draft.etag },
        payload: {},
      })
    ).statusCode,
  ).toBe(403);
  const remaining = await withSuperuser(database.superuserUrl, async (client) => {
    const result = await client.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM import_candidates WHERE draft_id=$1',
      [draft.id],
    );
    return result.rows[0]?.n;
  });
  expect(remaining).toBe('0');
  const otherRemaining = await withSuperuser(database.superuserUrl, async (client) => {
    const result = await client.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM import_candidates WHERE draft_id=$1',
      [otherDraft.id],
    );
    return result.rows[0]?.n;
  });
  expect(otherRemaining).toBe('1');
  expect(
    (await owner({ url: `/api/v1/spaces/${otherSpace}/imports/${otherDraft.id}` })).statusCode,
  ).toBe(404);
});

it('checks existing and whole-draft asset identities before readiness without financial writes', async () => {
  const crypto: AssetDefinition = {
    code: 'SYN',
    kind: 'crypto',
    decimalPlaces: 2,
    displayPrecision: 2,
    network: 'synthetic',
    contractAddress: 'synthetic-address',
  };
  try {
    const actorId = await withSuperuser(
      database.superuserUrl,
      async (client) =>
        (await client.query<{ id: string }>('SELECT id FROM users WHERE is_owner')).rows[0]!.id,
    );
    const created = await withTenantContext(
      fixture.runtime.db,
      { financialSpaceId: spaceId, actorId },
      (trx) =>
        createAssetsService().resolveAssetDefinition(trx, {
          financialSpaceId: spaceId,
          definition: crypto,
        }),
    );
    expect(created.ok).toBe(true);
  } catch {
    throw new Error('synthetic asset identity fixture failed');
  }
  const before = await financialSnapshot();
  let draft = await createDraft('identity-draft');
  const append = await mutate(draft, 'candidates', 'identity-page', {
    offset: 0,
    candidates: [
      candidate,
      {
        ...candidate,
        record: 2,
        source_account: 'Synthetic other account',
        source_currency: 'OTHER',
      },
    ],
  });
  expect(append.statusCode).toBe(200);
  draft = json<ImportMetadata>(append);
  const finalized = await mutate(draft, 'finalize', 'identity-finalize');
  expect(finalized.statusCode).toBe(200);
  draft = json<ImportMetadata>(finalized);
  const page = await pat(readPat, { url: url(draft.id, '/proposals') });
  expect(page.statusCode).toBe(200);
  const proposals = json<{ proposals: ImportProposal[] }>(page).proposals;
  const first = proposals.find((p) => p.kind === 'asset' && p.source_name === 'EUR')!;
  const second = proposals.find((p) => p.kind === 'asset' && p.source_name === 'OTHER')!;
  let key = 0;
  const choose = async (id: string, decision: ImportDecision, expected: number) => {
    const prior = draft.etag;
    const response = await mutate(draft, 'decisions', `identity-${String(key++)}`, {
      proposal_id: id,
      decision,
    });
    expect(response.statusCode).toBe(expected);
    if (expected === 200) draft = json<ImportMetadata>(response);
    else {
      const read = await pat(readPat, { url: url(draft.id) });
      expect(read.statusCode).toBe(200);
      expect(json<ImportMetadata>(read).etag === prior).toBe(true);
      expect(draft.status).toBe('ready');
    }
    expect(await financialSnapshot()).toEqual(before);
  };
  const fiat = (code: string): AssetDefinition => ({
    code,
    kind: 'fiat',
    decimalPlaces: 2,
    displayPrecision: 2,
    network: null,
    contractAddress: null,
  });
  const assetDecision = (definition: AssetDefinition): ImportDecision => ({
    kind: 'new_asset',
    definition,
    confirm_warnings: false,
  });
  for (const p of proposals) {
    const decision: ImportDecision =
      p.kind === 'asset'
        ? assetDecision(fiat(p.id === first.id ? 'EUR' : 'NEW'))
        : p.kind === 'account'
          ? {
              kind: 'new_account',
              name: 'Synthetic account',
              role: 'asset',
              opening: { mode: 'none' },
              confirm_warnings: false,
            }
          : p.kind === 'category'
            ? { kind: 'new_category', name: 'Synthetic category', confirm_warnings: false }
            : { kind: 'new_tag', name: 'Synthetic tag', confirm_warnings: false };
    await choose(p.id, decision, 200);
  }
  expect(draft.status).toBe('ready');
  await choose(first.id, assetDecision({ ...fiat('EUR'), decimalPlaces: 3 }), 422);
  await choose(first.id, assetDecision(crypto), 200); // Exact existing reuse is allowed.
  const changes: readonly Partial<AssetDefinition>[] = [
    { decimalPlaces: 3 },
    { displayPrecision: 1 },
    { kind: 'fiat', network: null, contractAddress: null },
    { network: 'other-network' },
    { contractAddress: 'other-address' },
  ];
  for (const change of changes)
    await choose(first.id, assetDecision({ ...crypto, ...change }), 422);
  const proposed = { ...crypto, code: 'NEW' };
  await choose(first.id, assetDecision({ ...crypto, code: 'ANOTHER' }), 200);
  await choose(second.id, assetDecision(proposed), 200);
  // NEW does not exist in Assets: only the second source label chose its definition.
  for (const change of changes)
    await choose(first.id, assetDecision({ ...proposed, ...change }), 422);
  await choose(first.id, assetDecision(proposed), 200);
  expect(draft.status).toBe('ready');
});

async function readyPromotion(
  suffix = 'promotion',
  extra = false,
  existing?: Record<'asset' | 'account' | 'category' | 'tag', string>,
  provenance?: Pick<
    ImportFile,
    'adapter_version' | 'profile_sha256' | 'record_start' | 'source_row_count'
  >,
) {
  const selectedFiles = (
    extra
      ? [...files, { ...files[0]!, file_handle: 'f2', file_sha256: 'b'.repeat(64), row_count: 1 }]
      : files
  ).map((file) => ({ ...file, ...provenance }));
  let response = await owner({
    method: 'POST',
    url: url(),
    headers: { 'idempotency-key': `${suffix}/create` },
    payload: { files: selectedFiles },
  });
  if (response.statusCode !== 201) throw new Error('synthetic promotion draft failed');
  let draft = json<ImportMetadata>(response);
  response = await mutate(draft, 'candidates', `${suffix}/append`, {
    offset: 0,
    candidates: [
      { ...candidate, record: provenance?.record_start ?? 1 },
      { ...candidate, record: (provenance?.record_start ?? 1) + 1 },
      ...(extra ? [{ ...candidate, file_handle: 'f2', file_sha256: 'b'.repeat(64) }] : []),
    ],
  });
  if (response.statusCode !== 200) throw new Error('synthetic promotion append failed');
  draft = json<ImportMetadata>(response);
  response = await mutate(draft, 'finalize', `${suffix}/finalize`);
  if (response.statusCode !== 200) throw new Error('synthetic promotion finalize failed');
  draft = json<ImportMetadata>(response);
  const listed = await owner({ url: url(draft.id, '/proposals') });
  const proposals = json<{ proposals: ImportProposal[] }>(listed).proposals;
  for (const proposal of proposals) {
    const decision: ImportDecision =
      existing !== undefined
        ? proposal.kind === 'account'
          ? {
              kind: 'existing_account',
              id: existing.account,
              opening: { mode: 'amount', quantity: '0', effective_date: '2020-01-01' },
              confirm_warnings: true,
            }
          : {
              kind: `existing_${proposal.kind}`,
              id: existing[proposal.kind],
              confirm_warnings: true,
            }
        : proposal.kind === 'asset'
          ? {
              kind: 'new_asset',
              definition: {
                code: 'EUR',
                kind: 'fiat',
                decimalPlaces: 2,
                displayPrecision: 2,
                network: null,
                contractAddress: null,
              },
              confirm_warnings: true,
            }
          : proposal.kind === 'account'
            ? {
                kind: 'new_account',
                name: 'Synthetic promotion account',
                role: 'liability',
                opening: { mode: 'amount', quantity: '10', effective_date: '2020-01-01' },
                confirm_warnings: true,
              }
            : proposal.kind === 'category'
              ? {
                  kind: 'new_category',
                  name: 'Synthetic promotion category',
                  confirm_warnings: true,
                }
              : { kind: 'new_tag', name: 'Synthetic promotion tag', confirm_warnings: true };
    response = await mutate(draft, 'decisions', `${suffix}/${proposal.id}`, {
      proposal_id: proposal.id,
      decision,
    });
    if (response.statusCode !== 200)
      throw new Error(
        `synthetic promotion decision failed: ${suffix}/${proposal.kind}/${response.statusCode}`,
      );
    draft = json<ImportMetadata>(response);
  }
  if (draft.status !== 'ready') throw new Error('synthetic promotion not ready');
  return draft;
}
function promotionRequest(
  draft: ImportMetadata,
  kind: 'preview' | 'commit',
  key: string,
  payload: Record<string, unknown> = {},
) {
  return {
    method: 'POST' as const,
    url: url(draft.id, `/promotion/${kind}`),
    headers: { 'idempotency-key': key, 'if-match': draft.etag },
    payload,
  };
}
function promotionReceipt(response: LightMyRequestResponse): string {
  // Never pass response bodies or raw receipts into matcher diagnostics.
  if (response.statusCode !== 200)
    throw new Error(`synthetic promotion preview status ${String(response.statusCode)}`);
  const body = json<{ receipt?: unknown }>(response);
  if (typeof body.receipt !== 'string') throw new Error('synthetic promotion receipt missing');
  return body.receipt;
}

it('public promotion previews without effects, commits and purges atomically, replays, and adds only new files', async () => {
  const draft = await readyPromotion();
  const before = await financialSnapshot();
  const preview = await owner(promotionRequest(draft, 'preview', 'confirmed-command'));
  const receipt = promotionReceipt(preview);
  expect(await financialSnapshot()).toEqual(before);
  const safe = json<{
    entry_count: number;
    consequences: { kind: string; postings: { quantity_atoms: string }[] }[];
  }>(preview);
  expect(safe.entry_count).toBe(3);
  expect(safe.consequences[0]?.postings.map((leg) => leg.quantity_atoms)).toEqual([
    '-1000',
    '1000',
  ]);
  const committed = await owner(
    promotionRequest(draft, 'commit', 'confirmed-command', { receipt }),
  );
  expect(committed.statusCode).toBe(200);
  const current = await owner({ url: `/api/v1/spaces/${spaceId}/transactions` });
  expect(current.statusCode).toBe(200);
  const retainedComments = json<{ transactions: { comment?: unknown; merchant?: unknown }[] }>(
    current,
  ).transactions;
  expect(
    retainedComments.length === 2 &&
      retainedComments.every(
        (item) => item.comment === candidate.comment && item.merchant === candidate.merchant,
      ),
  ).toBe(true);
  const after = await financialSnapshot();
  const replay = await owner(promotionRequest(draft, 'commit', 'confirmed-command', { receipt }));
  expect(replay.statusCode).toBe(200);
  expect(await financialSnapshot()).toEqual(after);
  const removed = await owner({ url: url(draft.id) });
  expect(removed.statusCode).toBe(404);
  const changed = await owner({
    ...promotionRequest(draft, 'commit', 'confirmed-command', { receipt }),
    headers: { 'idempotency-key': 'confirmed-command', 'if-match': `${draft.etag.slice(0, -1)}1"` },
  });
  expect(changed.statusCode).toBe(409);
  const repeated = await readyPromotion('same-set');
  const repeatedReceipt = promotionReceipt(
    await owner(promotionRequest(repeated, 'preview', 'same-set-command')),
  );
  const repeatedResult = await owner(
    promotionRequest(repeated, 'commit', 'same-set-command', { receipt: repeatedReceipt }),
  );
  expect(repeatedResult.statusCode).toBe(200);
  expect(json<{ result_id: string }>(repeatedResult).result_id).toBe(
    json<{ result_id: string }>(committed).result_id,
  );
  const repeatedSnapshot = await financialSnapshot();
  for (const table of Object.keys(after)) {
    if (table !== 'mutation_results') expect(repeatedSnapshot[table]).toBe(after[table]);
  }
  const added = await readyPromotion('added', true);
  const newReceipt = promotionReceipt(
    await owner(promotionRequest(added, 'preview', 'added-command')),
  );
  const increment = await owner(
    promotionRequest(added, 'commit', 'added-command', { receipt: newReceipt }),
  );
  expect(increment.statusCode).toBe(200);
  const laterSnapshot = await financialSnapshot();
  const historical = await readyPromotion('historical-a');
  const historicalReceipt = promotionReceipt(
    await owner(promotionRequest(historical, 'preview', 'historical-command')),
  );
  const historicalResult = await owner(
    promotionRequest(historical, 'commit', 'historical-command', { receipt: historicalReceipt }),
  );
  expect(historicalResult.statusCode).toBe(200);
  expect(json<{ result_id: string }>(historicalResult).result_id).toBe(
    json<{ result_id: string }>(committed).result_id,
  );
  const finalSnapshot = await financialSnapshot();
  for (const table of Object.keys(laterSnapshot)) {
    if (table !== 'mutation_results') expect(finalSnapshot[table]).toBe(laterSnapshot[table]);
  }

  const counts = await withSuperuser(
    database.superuserUrl,
    async (client) =>
      (
        await client.query<{
          entries: string;
          accounts: string;
          openings: string;
          tags: string;
          retained: string;
        }>(`SELECT
    (SELECT count(*)::text FROM journal_entries) entries,
    (SELECT count(*)::text FROM accounts WHERE visibility='user') accounts,
    (SELECT count(*)::text FROM journal_entries WHERE entry_kind='opening') openings,
    (SELECT count(*)::text FROM tags) tags,
    (SELECT count(*)::text FROM import_candidates) retained`)
      ).rows[0],
  );
  expect(counts).toEqual({ entries: '4', accounts: '1', openings: '1', tags: '1', retained: '0' });
});

it('commits disjoint original-record ranges, rejects overlaps and preserves the pilot after a later rollback', async () => {
  const first = await readyPromotion('range-pilot', false, undefined, {
    record_start: 1,
    source_row_count: 4,
  });
  const firstReceipt = promotionReceipt(
    await owner(promotionRequest(first, 'preview', 'range-one')),
  );
  const firstResult = await owner(
    promotionRequest(first, 'commit', 'range-one', { receipt: firstReceipt }),
  );
  expect(firstResult.statusCode).toBe(200);
  expect(json<{ entry_count: number }>(firstResult).entry_count).toBe(3);
  const next = await readyPromotion('range-next', false, undefined, {
    record_start: 3,
    source_row_count: 4,
  });
  const priorResources = await withSuperuser(database.superuserUrl, async (client) => {
    const rows = await client.query<{ resource_kind: string; resource_id: string }>(
      'SELECT resource_kind,resource_id FROM import_resource_mappings',
    );
    return new Map(rows.rows.map((row) => [row.resource_kind, row.resource_id]));
  });
  const nextProposals = json<{ proposals: ImportProposal[] }>(
    await owner({ url: url(next.id, '/proposals') }),
  ).proposals;
  let selected = next;
  for (const proposal of nextProposals) {
    const decision: ImportDecision = {
      kind: `existing_${proposal.kind}`,
      id: priorResources.get(proposal.kind)!,
      confirm_warnings: true,
      ...(proposal.kind === 'account'
        ? { opening: { mode: 'amount' as const, quantity: '10', effective_date: '2020-01-01' } }
        : {}),
    } as ImportDecision;
    const response = await mutate(selected, 'decisions', `range-reuse/${proposal.id}`, {
      proposal_id: proposal.id,
      decision,
    });
    expect(response.statusCode).toBe(200);
    selected = json<ImportMetadata>(response);
  }
  const nextPreview = await owner(promotionRequest(selected, 'preview', 'range-two'));
  const nextReceipt = promotionReceipt(nextPreview);
  expect(json<{ entry_count: number }>(nextPreview).entry_count).toBe(2);
  const before = await financialSnapshot();
  try {
    await withSuperuser(database.superuserUrl, async (client) => {
      await client.query(
        "CREATE FUNCTION public.synthetic_range_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic range fault'; END $$",
      );
      await client.query(
        'CREATE TRIGGER synthetic_range_failure BEFORE INSERT ON public.import_source_links FOR EACH ROW EXECUTE FUNCTION public.synthetic_range_failure()',
      );
    });
    const failed = await owner(
      promotionRequest(selected, 'commit', 'range-two', { receipt: nextReceipt }),
    );
    expect(failed.statusCode).toBe(500);
    expect(await financialSnapshot()).toEqual(before);
  } finally {
    await withSuperuser(database.superuserUrl, async (client) => {
      await client.query(
        'DROP TRIGGER IF EXISTS synthetic_range_failure ON public.import_source_links',
      );
      await client.query('DROP FUNCTION IF EXISTS public.synthetic_range_failure()');
    });
  }
  const committed = await owner(
    promotionRequest(selected, 'commit', 'range-two', { receipt: nextReceipt }),
  );
  expect(committed.statusCode).toBe(200);
  expect(json<{ entry_count: number }>(committed).entry_count).toBe(2);
  const after = await financialSnapshot();
  const replay = await owner(
    promotionRequest(first, 'commit', 'range-one', { receipt: firstReceipt }),
  );
  expect(replay.statusCode).toBe(200);
  expect(json<{ result_id: string }>(replay).result_id).toBe(
    json<{ result_id: string }>(firstResult).result_id,
  );
  expect(await financialSnapshot()).toEqual(after);
  const overlap = await readyPromotion('range-overlap', false, undefined, {
    record_start: 2,
    source_row_count: 4,
  });
  expect(
    (await owner(promotionRequest(overlap, 'preview', 'range-overlap-command'))).statusCode,
  ).toBe(409);
  const counts = await withSuperuser(
    database.superuserUrl,
    async (client) =>
      (
        await client.query<{
          ordinals: number[];
          entries: string;
          openings: string;
          results: string;
          unbalanced: string;
        }>(`SELECT
      (SELECT array_agg(source_ordinal ORDER BY source_ordinal) FROM import_source_links WHERE source_ordinal IS NOT NULL) ordinals,
      (SELECT count(*)::text FROM journal_entries) entries,
      (SELECT count(*)::text FROM journal_entries WHERE entry_kind='opening') openings,
      (SELECT count(*)::text FROM import_results) results,
      (SELECT count(*)::text FROM (SELECT revision_id,asset_id FROM postings GROUP BY revision_id,asset_id HAVING sum(quantity)<>0) bad) unbalanced`)
      ).rows[0],
  );
  expect(counts).toEqual({
    ordinals: [1, 2, 3, 4],
    entries: '5',
    openings: '1',
    results: '2',
    unbalanced: '0',
  });
});

it('validates range pairs, bounds, size and original candidate ordinals at staging', async () => {
  for (const selected of [
    [{ ...files[0]!, record_start: 1 }],
    [{ ...files[0]!, source_row_count: 4 }],
    [{ ...files[0]!, record_start: 4, source_row_count: 4 }],
    [{ ...files[0]!, record_start: 1, source_row_count: 1000, row_count: 501 }],
    [
      { ...files[0]!, record_start: 1, source_row_count: 4 },
      { ...files[0]!, file_handle: 'f2', file_sha256: 'b'.repeat(64) },
    ],
  ]) {
    const response = await owner({
      method: 'POST',
      url: url(),
      headers: { 'idempotency-key': randomUUID() },
      payload: { files: selected },
    });
    expect(response.statusCode).toBe(422);
  }
  const response = await owner({
    method: 'POST',
    url: url(),
    headers: { 'idempotency-key': 'range-offset-create' },
    payload: { files: [{ ...files[0]!, record_start: 3, source_row_count: 4 }] },
  });
  expect(response.statusCode).toBe(201);
  const draft = json<ImportMetadata>(response);
  expect(
    (await mutate(draft, 'candidates', 'range-renumbered', { offset: 0, candidates: [candidate] }))
      .statusCode,
  ).toBe(422);
  expect(
    (
      await mutate(draft, 'candidates', 'range-original', {
        offset: 0,
        candidates: [
          { ...candidate, record: 3 },
          { ...candidate, record: 4 },
        ],
      })
    ).statusCode,
  ).toBe(200);
});

it('denies each missing promotion scope before preview, commit and purged replay disclosure', async () => {
  const scopes = [
    'imports:read',
    'imports:commit',
    'transactions:read',
    'transactions:write',
    'accounts:read',
    'accounts:write',
    'configuration:read',
    'configuration:write',
  ];
  const draft = await readyPromotion();
  const receipt = promotionReceipt(
    await owner(promotionRequest(draft, 'preview', 'scope-command')),
  );
  const tokens: string[] = [];
  for (const missing of scopes) {
    const issued = await owner({
      method: 'POST',
      url: `/api/v1/spaces/${spaceId}/personal-access-tokens`,
      payload: { scopes: scopes.filter((scope) => scope !== missing) },
    });
    if (issued.statusCode !== 201) throw new Error('synthetic scope credential setup failed');
    const token = json<{ token: string }>(issued).token;
    tokens.push(token);
    for (const kind of ['preview', 'commit'] as const) {
      const response = await pat(
        token,
        promotionRequest(draft, kind, 'scope-command', kind === 'commit' ? { receipt } : {}),
      );
      expect(response.statusCode).toBe(403);
    }
  }
  const committed = await owner(promotionRequest(draft, 'commit', 'scope-command', { receipt }));
  expect(committed.statusCode).toBe(200);
  for (const token of tokens) {
    const response = await pat(
      token,
      promotionRequest(draft, 'commit', 'scope-command', { receipt }),
    );
    expect(response.statusCode).toBe(403);
  }
});

it('rolls back every owner, result, producer, source-link and success-purge fault', async () => {
  const draft = await readyPromotion('faults');
  const receipt = promotionReceipt(
    await owner(promotionRequest(draft, 'preview', 'fault-command')),
  );
  const before = await financialSnapshot();
  for (const table of [
    'assets',
    'accounts',
    'categories',
    'tags',
    'mutation_results',
    'import_results',
    'audit_events',
    'ledger_versions',
    'space_event_sequences',
    'outbox_events',
    'import_source_links',
    'import_resource_mappings',
    'import_drafts',
  ]) {
    try {
      await withSuperuser(database.superuserUrl, async (client) => {
        await client.query(
          "CREATE FUNCTION public.synthetic_promotion_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic promotion fault'; END $$",
        );
        await client.query(
          `CREATE TRIGGER synthetic_promotion_failure BEFORE ${table === 'import_drafts' ? 'DELETE' : 'INSERT'} ON public.${table} FOR EACH ROW EXECUTE FUNCTION public.synthetic_promotion_failure()`,
        );
      });
      const failed = await owner(promotionRequest(draft, 'commit', 'fault-command', { receipt }));
      expect(failed.statusCode).toBe(500);
      expect(await financialSnapshot()).toEqual(before);
      const retained = await owner({ url: url(draft.id) });
      expect(retained.statusCode).toBe(200);
    } finally {
      await withSuperuser(database.superuserUrl, async (client) => {
        await client.query(`DROP TRIGGER IF EXISTS synthetic_promotion_failure ON public.${table}`);
        await client.query('DROP FUNCTION IF EXISTS public.synthetic_promotion_failure()');
      });
    }
  }
  const completed = await owner(promotionRequest(draft, 'commit', 'fault-command', { receipt }));
  expect(completed.statusCode).toBe(200);
});

it('measures genuine full mixed public preview and promotion including auth, receipt, conversion, purge, COMMIT and response', async () => {
  const values: StagedCandidate[] = [];
  const rowCounts = Array.from({ length: 15 }, () => 0);
  const currencies = ['EUR', 'USD', 'GBP', 'RUB'];
  let occurrence = 0;
  for (const [kind, count] of [
    ['expense', 10000],
    ['income', 1400],
    ['same_asset_transfer', 376],
    ['fx_transfer', 162],
  ] as const) {
    for (let index = 0; index < count; index++) {
      const file = occurrence % 15,
        record = Math.floor(occurrence / 15) + 1,
        account = index % 62;
      occurrence++;
      rowCounts[file] = record;
      const transfer = kind === 'same_asset_transfer' || kind === 'fx_transfer';
      const destination = kind === 'same_asset_transfer' ? (account + 4) % 60 : (account + 1) % 62;
      values.push({
        ...candidate,
        file_handle: `f${String(file + 1)}`,
        file_sha256: (file + 1).toString(16).padStart(64, '0'),
        record,
        operation: kind,
        effective_date: '2020-01-02',
        source_account: `Synthetic mixed account ${String(account)}`,
        source_currency: currencies[account % 4]!,
        source_quantity: '1.23',
        destination: transfer
          ? {
              account: `Synthetic mixed account ${String(destination)}`,
              currency: currencies[destination % 4]!,
              quantity: kind === 'fx_transfer' ? '2.46' : '1.23',
            }
          : null,
        category: transfer
          ? null
          : {
              name: `Synthetic mixed category ${String((index % 130) + (kind === 'income' ? 130 : 0))}`,
              direction: kind,
            },
        tag: `Synthetic mixed tag ${String(index % 104)}`,
        provenance: {
          ...candidate.provenance,
          reporting_currency: currencies[account % 4]!,
          advisory_rate: kind === 'fx_transfer' && index % 2 === 0 ? '2' : null,
          system_category: transfer ? '' : 'Synthetic source category',
          transfer_category: transfer ? 'Synthetic transfer' : null,
        },
      });
    }
  }
  values.sort(
    (a, b) =>
      Number(a.file_handle.slice(1)) - Number(b.file_handle.slice(1)) || a.record - b.record,
  );
  const created = await owner({
    method: 'POST',
    url: url(),
    headers: { 'idempotency-key': 'public-mix' },
    payload: {
      files: rowCounts.map((rows, index) => ({
        file_handle: `f${String(index + 1)}`,
        file_sha256: (index + 1).toString(16).padStart(64, '0'),
        row_count: rows,
        bytes: rows * 250,
      })),
    },
  });
  if (created.statusCode !== 201) throw new Error('synthetic full public preparation failed');
  let draft = json<ImportMetadata>(created);
  for (let offset = 0; offset < values.length; offset += 50) {
    const appended = await mutate(draft, 'candidates', `public-mix/${String(offset)}`, {
      offset,
      candidates: values.slice(offset, offset + 50),
    });
    if (appended.statusCode !== 200) throw new Error('synthetic full public append failed');
    draft = json<ImportMetadata>(appended);
  }
  const finalized = await mutate(draft, 'finalize', 'public-mix/finalize');
  if (finalized.statusCode !== 200) throw new Error('synthetic full public finalize failed');
  draft = json<ImportMetadata>(finalized);
  const proposals: ImportProposal[] = [];
  let offset: number | null = 0;
  while (offset !== null) {
    const page = await owner({ url: url(draft.id, `/proposals?offset=${String(offset)}`) });
    if (page.statusCode !== 200) throw new Error('synthetic full public proposals failed');
    const data = json<{ proposals: ImportProposal[]; next_offset: number | null }>(page);
    proposals.push(...data.proposals);
    offset = data.next_offset;
  }
  for (const proposal of proposals) {
    const index = Number(proposal.source_name.split(' ').at(-1));
    const decision: ImportDecision =
      proposal.kind === 'asset'
        ? {
            kind: 'new_asset',
            definition: {
              code: proposal.source_name,
              kind: 'fiat',
              decimalPlaces: 2,
              displayPrecision: 2,
              network: null,
              contractAddress: null,
            },
            confirm_warnings: true,
          }
        : proposal.kind === 'account'
          ? {
              kind: 'new_account',
              name: proposal.source_name,
              role: index % 7 === 0 ? 'liability' : 'asset',
              opening: { mode: 'amount', quantity: '100', effective_date: '2020-01-01' },
              confirm_warnings: true,
            }
          : proposal.kind === 'category'
            ? { kind: 'new_category', name: proposal.source_name, confirm_warnings: true }
            : { kind: 'new_tag', name: proposal.source_name, confirm_warnings: true };
    const revised = await mutate(draft, 'decisions', `public-mix/${proposal.id}`, {
      proposal_id: proposal.id,
      decision,
    });
    if (revised.statusCode !== 200) throw new Error('synthetic full public mapping failed');
    draft = json<ImportMetadata>(revised);
  }
  const scopes = [
    'imports:read',
    'imports:commit',
    'transactions:read',
    'transactions:write',
    'accounts:read',
    'accounts:write',
    'configuration:read',
    'configuration:write',
  ];
  const issued = await owner({
    method: 'POST',
    url: `/api/v1/spaces/${spaceId}/personal-access-tokens`,
    payload: { scopes },
  });
  if (issued.statusCode !== 201) throw new Error('synthetic full public authority failed');
  const token = json<{ token: string }>(issued).token;
  const address = await fixture.server.listen({ host: '127.0.0.1', port: 0 });
  const publicCall = async (kind: 'preview' | 'commit', payload: Record<string, unknown>) => {
    const started = performance.now(),
      deadline = Date.now() + 30000;
    const response = await fetch(`${address}${url(draft.id, `/promotion/${kind}`)}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'idempotency-key': 'public-mix-confirmed',
        'if-match': draft.etag,
        'x-valtally-promotion-deadline': String(deadline),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(30000),
    });
    const body: unknown = await response.json();
    if (response.status !== 200)
      throw new Error(`synthetic full public ${kind} failed: ${String(response.status)}`);
    return { body, elapsedMs: Math.round(performance.now() - started) };
  };
  const preview = await publicCall('preview', {});
  const receipt = (preview.body as { receipt?: unknown }).receipt;
  if (typeof receipt !== 'string') throw new Error('synthetic full public receipt missing');
  const result = await publicCall('commit', { receipt });
  const counts = await withSuperuser(
    database.superuserUrl,
    async (client) =>
      (
        await client.query<{
          entries: string;
          fx: string;
          links: string;
          retained: string;
          unbalanced: string;
        }>(`SELECT
    (SELECT count(*)::text FROM journal_entries) entries,
    (SELECT count(*)::text FROM journal_entry_revisions WHERE execution_source_asset_id IS NOT NULL) fx,
    (SELECT count(*)::text FROM import_source_links) links,
    (SELECT count(*)::text FROM import_candidates) retained,
    (SELECT count(*)::text FROM (SELECT revision_id,asset_id FROM postings GROUP BY revision_id,asset_id HAVING sum(quantity)<>0) bad) unbalanced`)
      ).rows[0],
  );
  expect(counts).toEqual({
    entries: '12000',
    fx: '162',
    links: '12000',
    retained: '0',
    unbalanced: '0',
  });
  expect(result.elapsedMs < 30000).toBe(true);
  console.info(
    JSON.stringify({
      checkpoint: 'full-public-synthetic',
      files: 15,
      occurrences: 11938,
      previewMs: preview.elapsedMs,
      promotionMs: result.elapsedMs,
      totalBudgetMs: 30000,
      realHttp: true,
      realCommit: true,
      counts,
      realSourceAcceptance: false,
    }),
  );
}, 180000);

it('enforces receipt expiry for new effects while exact replay survives expired receipts and purged staging', async () => {
  const draft = await readyPromotion('expiry');
  const receipt = promotionReceipt(
    await owner(promotionRequest(draft, 'preview', 'expiry-command')),
  );
  const payload: unknown = JSON.parse(
    Buffer.from(receipt.split('.')[1]!, 'base64url').toString('utf8'),
  );
  if (!Array.isArray(payload) || payload.length !== 8)
    throw new Error('synthetic receipt shape failed');
  payload[7] = new Date(Date.now() - 1000).toISOString();
  const codec: PreviewReceiptCodec<unknown> = {
    prefix: 'vlt_import_preview_1',
    pattern: /^vlt_import_preview_1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/,
    maximumLength: 1100,
    keyInfo: Buffer.from('valtally/import-preview-receipt/v1'),
    isPayload: (value): value is unknown => value !== undefined,
  };
  const expired = signPreviewReceipt(syntheticMasterKey, spaceId, codec, payload);
  const before = await financialSnapshot();
  const denied = await owner(
    promotionRequest(draft, 'commit', 'expiry-command', { receipt: expired }),
  );
  expect(denied.statusCode).toBe(422);
  expect(await financialSnapshot()).toEqual(before);
  const responses = await Promise.all([
    owner(promotionRequest(draft, 'commit', 'expiry-command', { receipt })),
    owner(promotionRequest(draft, 'commit', 'expiry-command', { receipt })),
  ]);
  expect(responses.map((response) => response.statusCode)).toEqual([200, 200]);
  const after = await financialSnapshot();
  const replay = await owner(
    promotionRequest(draft, 'commit', 'expiry-command', { receipt: expired }),
  );
  expect(replay.statusCode).toBe(200);
  expect(await financialSnapshot()).toEqual(after);
});

it('denies cross-space and CSRF before disclosure, purges authenticated expired drafts and rejects stale metadata and changed continuity', async () => {
  const draft = await readyPromotion('guards');
  const request = promotionRequest(draft, 'preview', 'guard-command');
  const foreign = await owner({ ...request, url: request.url.replace(spaceId, randomUUID()) });
  expect(foreign.statusCode).toBe(404);
  const csrfDenied = await owner({
    ...request,
    headers: { ...request.headers, [CSRF_HEADER]: 'wrong' },
  });
  expect(csrfDenied.statusCode).toBe(403);
  const expired = await createDraft('expired-guard');
  await withSuperuser(database.superuserUrl, (client) =>
    client.query("UPDATE import_drafts SET expires_at=now()-interval '1 day' WHERE id=$1", [
      expired.id,
    ]),
  );
  const scopeDenied = await pat(stagePat, request);
  expect(scopeDenied.statusCode).toBe(403);
  const remaining = await withSuperuser(
    database.superuserUrl,
    async (client) =>
      (
        await client.query<{ count: string }>(
          'SELECT count(*)::text AS count FROM import_drafts WHERE id=$1',
          [expired.id],
        )
      ).rows[0]?.count,
  );
  expect(remaining).toBe('0');
  const receipt = promotionReceipt(await owner(request));
  await withSuperuser(database.superuserUrl, (client) =>
    client.query('UPDATE financial_spaces SET version=version+1 WHERE id=$1', [spaceId]),
  );
  const stale = await owner(promotionRequest(draft, 'commit', 'guard-command', { receipt }));
  expect(stale.statusCode).toBe(409);
  const fresh = promotionReceipt(await owner(request));
  const success = await owner(
    promotionRequest(draft, 'commit', 'guard-command', { receipt: fresh }),
  );
  expect(success.statusCode).toBe(200);
  const changed = await readyPromotion('changed-file');
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query(
      "UPDATE import_drafts SET files=jsonb_set(files,'{0,file_sha256}',to_jsonb($1::text)) WHERE id=$2",
      ['d'.repeat(64), changed.id],
    );
    await client.query(
      "UPDATE import_candidates SET candidate=jsonb_set(candidate,'{file_sha256}',to_jsonb($1::text)) WHERE draft_id=$2",
      ['d'.repeat(64), changed.id],
    );
  });
  const changedResponse = await owner(promotionRequest(changed, 'preview', 'changed-file-command'));
  expect(changedResponse.statusCode).toBe(409);
  const assumptions = await readyPromotion('changed-assumptions');
  const proposed = json<{ proposals: ImportProposal[] }>(
    await owner({ url: url(assumptions.id, '/proposals') }),
  ).proposals.find((item) => item.kind === 'account')!;
  const revised = await mutate(assumptions, 'decisions', 'change-assumption', {
    proposal_id: proposed.id,
    decision: {
      kind: 'new_account',
      name: 'Synthetic changed assumption',
      role: 'liability',
      opening: { mode: 'amount', quantity: '10', effective_date: '2020-01-01' },
      confirm_warnings: true,
    },
  });
  expect(revised.statusCode).toBe(200);
  const changedPlan = await owner(
    promotionRequest(json<ImportMetadata>(revised), 'preview', 'changed-plan-command'),
  );
  expect(changedPlan.statusCode).toBe(409);
});

it('consumes the public deadline before and during its transaction and recovers the pool without partial effects', async () => {
  const draft = await readyPromotion('deadline');
  const receipt = promotionReceipt(
    await owner(promotionRequest(draft, 'preview', 'deadline-command')),
  );
  const command = promotionRequest(draft, 'commit', 'deadline-command', { receipt });
  const before = await financialSnapshot();
  const early = await owner({
    ...command,
    headers: { ...command.headers, 'x-valtally-promotion-deadline': String(Date.now() + 4000) },
  });
  expect(early.statusCode).toBe(500);
  expect(await financialSnapshot()).toEqual(before);
  try {
    await withSuperuser(database.superuserUrl, async (client) => {
      await client.query(
        'CREATE FUNCTION public.synthetic_promotion_delay() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(0.3); RETURN NEW; END $$',
      );
      await client.query(
        'CREATE TRIGGER synthetic_promotion_delay BEFORE INSERT ON import_results FOR EACH ROW EXECUTE FUNCTION public.synthetic_promotion_delay()',
      );
    });
    const during = await owner({
      ...command,
      headers: { ...command.headers, 'x-valtally-promotion-deadline': String(Date.now() + 5150) },
    });
    expect(during.statusCode).toBe(500);
    expect(await financialSnapshot()).toEqual(before);
  } finally {
    await withSuperuser(database.superuserUrl, async (client) => {
      await client.query('DROP TRIGGER IF EXISTS synthetic_promotion_delay ON import_results');
      await client.query('DROP FUNCTION IF EXISTS public.synthetic_promotion_delay()');
    });
  }
  const recovered = await owner(command);
  expect(recovered.statusCode).toBe(200);
});

it('rejects invalid owner names in staging before any producer effect', async () => {
  const draft = await readyPromotion('owner-validation');
  const proposals = json<{ proposals: ImportProposal[] }>(
    await owner({ url: url(draft.id, '/proposals') }),
  ).proposals;
  for (const kind of ['account', 'category'] as const) {
    const proposal = proposals.find((item) => item.kind === kind)!;
    const decision: ImportDecision =
      kind === 'account'
        ? {
            kind: 'new_account',
            name: '😀'.repeat(41),
            role: 'asset',
            opening: { mode: 'none' },
            confirm_warnings: true,
          }
        : { kind: 'new_category', name: '😀'.repeat(41), confirm_warnings: true };
    const before = await financialSnapshot();
    const revised = await mutate(draft, 'decisions', `invalid-${kind}`, {
      proposal_id: proposal.id,
      decision,
    });
    expect(revised.statusCode).toBe(422);
    expect(await financialSnapshot()).toEqual(before);
  }
});

it('promotes explicit existing asset, account, category and tag mappings without recreating resources or a zero opening', async () => {
  const space = json<{ base_asset: { id: string } }>(
    await owner({ url: `/api/v1/spaces/${spaceId}` }),
  );
  const account = await owner({
    method: 'POST',
    url: `/api/v1/spaces/${spaceId}/accounts`,
    headers: { 'idempotency-key': 'existing-account' },
    payload: {
      name: 'Synthetic existing account',
      account_type: 'generic',
      accounting_role: 'liability',
      asset_policy: { kind: 'single_asset', asset: { id: space.base_asset.id } },
    },
  });
  expect(account.statusCode).toBe(201);
  const category = await owner({
    method: 'POST',
    url: `/api/v1/spaces/${spaceId}/categories`,
    headers: { 'idempotency-key': 'existing-category' },
    payload: { name: 'Synthetic existing category', direction: 'expense' },
  });
  expect(category.statusCode).toBe(201);
  const tag = randomUUID();
  await withSuperuser(database.superuserUrl, (client) =>
    client.query('INSERT INTO tags(id,financial_space_id,name) VALUES($1,$2,$3)', [
      tag,
      spaceId,
      'Synthetic existing tag',
    ]),
  );
  const existing = {
    asset: space.base_asset.id,
    account: json<{ account_id: string }>(account).account_id,
    category: json<{ id: string }>(category).id,
    tag,
  };
  const draft = await readyPromotion('existing-resources', false, existing);
  const before = await financialSnapshot();
  const receipt = promotionReceipt(
    await owner(promotionRequest(draft, 'preview', 'existing-command')),
  );
  expect(await financialSnapshot()).toEqual(before);
  const committed = await owner(promotionRequest(draft, 'commit', 'existing-command', { receipt }));
  expect(committed.statusCode).toBe(200);
  const counts = await withSuperuser(
    database.superuserUrl,
    async (client) =>
      (
        await client.query<{
          accounts: string;
          categories: string;
          tags: string;
          openings: string;
          tagged: string;
        }>(
          `SELECT
    (SELECT count(*)::text FROM accounts WHERE financial_space_id=$1 AND account_type <> 'system') AS accounts,
    (SELECT count(*)::text FROM categories WHERE financial_space_id=$1) AS categories,
    (SELECT count(*)::text FROM tags WHERE financial_space_id=$1) AS tags,
    (SELECT count(*)::text FROM journal_entries WHERE financial_space_id=$1 AND entry_kind='opening') AS openings,
    (SELECT count(*)::text FROM journal_revision_tags WHERE financial_space_id=$1 AND tag_id=$2) AS tagged`,
          [spaceId, tag],
        )
      ).rows[0],
  );
  expect(counts).toEqual({
    accounts: '1',
    categories: '59',
    tags: '1',
    openings: '0',
    tagged: '2',
  });
});

it('isolates migration sources, preserves legacy replay, and blocks changed interpretation', async () => {
  const promote = async (draft: ImportMetadata, key: string) => {
    const preview = await owner(promotionRequest(draft, 'preview', key));
    const receipt = promotionReceipt(preview);
    const response = await owner(promotionRequest(draft, 'commit', key, { receipt }));
    expect(response.statusCode).toBe(200);
    return json<{ result_id: string; replayed: boolean }>(response);
  };
  const legacy = await readyPromotion('legacy-source');
  const legacyResult = await promote(legacy, 'legacy-commit');
  const existing = await withSuperuser(database.superuserUrl, async (client) => {
    const ids = {} as Record<'asset' | 'account' | 'category' | 'tag', string>;
    for (const [kind, table] of [
      ['asset', 'assets'],
      ['account', 'accounts'],
      ['category', 'categories'],
      ['tag', 'tags'],
    ] as const) {
      const result = await client.query<{ id: string }>(
        `SELECT id FROM ${table} WHERE financial_space_id = $1 ${
          kind === 'account'
            ? "AND visibility = 'user'"
            : kind === 'category'
              ? "AND name = 'Synthetic promotion category' AND direction = 'expense'"
              : ''
        } ORDER BY id`,
        [spaceId],
      );
      ids[kind] = result.rows[0]!.id;
    }
    return ids;
  });
  const sources = ['alpha', 'beta'].map((source) => ({
    adapter_version: `migration.${source}.v1`,
    profile_sha256: 'c'.repeat(64),
  }));
  const results: string[] = [];
  for (const [index, provenance] of sources.entries()) {
    const draft = await readyPromotion(`source-${index}`, false, existing, provenance);
    results.push((await promote(draft, `source-${index}-commit`)).result_id);
  }
  expect(new Set([legacyResult.result_id, ...results]).size).toBe(3);
  const replayLegacy = await readyPromotion('legacy-replay');
  const beforeLegacyReplay = await financialSnapshot();
  expect(await promote(replayLegacy, 'legacy-replay-commit')).toMatchObject({
    result_id: legacyResult.result_id,
    replayed: true,
  });
  const afterLegacyReplay = await financialSnapshot();
  // A fresh command records its own receipt even when its financial result replays.
  for (const table of Object.keys(beforeLegacyReplay)) {
    if (table !== 'mutation_results')
      expect(afterLegacyReplay[table]).toBe(beforeLegacyReplay[table]);
  }
  for (const [index, provenance] of sources.entries()) {
    const draft = await readyPromotion(`source-${index}-replay`, false, existing, provenance);
    const beforeReplay = await financialSnapshot();
    expect(await promote(draft, `source-${index}-replay-commit`)).toMatchObject({
      result_id: results[index],
      replayed: true,
    });
    const afterReplay = await financialSnapshot();
    for (const table of Object.keys(beforeReplay)) {
      if (table !== 'mutation_results') expect(afterReplay[table]).toBe(beforeReplay[table]);
    }
  }
  const changed = await readyPromotion('changed-profile', false, existing, {
    ...sources[0]!,
    profile_sha256: 'd'.repeat(64),
  });
  const before = await financialSnapshot();
  expect(
    (await owner(promotionRequest(changed, 'preview', 'changed-profile-preview'))).statusCode,
  ).toBe(409);
  expect(await financialSnapshot()).toEqual(before);
  for (const provenance of [
    { adapter_version: 'migration.alpha.v1' },
    { profile_sha256: 'a'.repeat(64) },
    { adapter_version: 'arbitrary' },
  ]) {
    const response = await owner({
      method: 'POST',
      url: url(),
      headers: { 'idempotency-key': randomUUID() },
      payload: { files: files.map((file) => ({ ...file, ...provenance })) },
    });
    expect([400, 422]).toContain(response.statusCode);
  }
});
