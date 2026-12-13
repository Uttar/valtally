import { createSpaceAuthorizer } from '../../src/http/principal.js';
import type { FastifyRequest } from 'fastify';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { IdentityProvider } from '../../identity-provider.js';
import { createAiConnections } from '../../src/access/ai-connections.js';
import { createAccountDeletion } from '../../src/access/account-deletion.js';
import { createAccountOpeningsService } from '../../src/ledger/openings.js';
import { createAuditWriter } from '../../src/audit/service.js';
import { createOutboxWriter } from '../../src/events/outbox.js';
import { createMutationResults } from '../../src/commands/results.js';
import { createInvitations } from '../../src/access/invitations.js';
import { createFederatedAccess } from '../../src/access/federation.js';
import { authenticateSession } from '../../src/access/sessions.js';
import { createSpacesService } from '../../src/access/spaces.js';
import { createAssetsService } from '../../src/assets/service.js';
import {
  createMigrationDatabase,
  createRuntimeDatabase,
  type Database,
} from '../../src/database.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { withTenantContext } from '../../src/tenancy.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import { createTestDatabase, withSuperuser, type TestDatabase } from './helpers/postgres.js';
let database: TestDatabase;
let runtime: Database;
const issuer = 'https://identity.synthetic.invalid/realms/valtally';
const mail = vi
  .fn<(email: string, locale: 'en' | 'ru' | 'fr') => Promise<void>>()
  .mockResolvedValue(undefined);
const provider: IdentityProvider = {
  apiVersion: 1,
  issuer,
  publicOrigin: 'https://app.synthetic.invalid',
  accountUrl: `${issuer}/account`,
  logoutUrl: `${issuer}/logout`,
  begin: vi.fn(),
  complete: vi.fn(),
  verifyLogout: vi.fn(),
  sendSpaceInvitation: mail,
};
beforeEach(async () => {
  mail.mockReset();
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
  runtime = createRuntimeDatabase(database.runtimeUrl, { error() {} });
});
afterEach(async () => {
  await runtime?.close();
  await database?.drop();
});
async function actor(email: string) {
  const result = await createFederatedAccess(runtime.db, issuer).signIn({
    issuer,
    subject: randomUUID(),
    providerSessionId: randomUUID(),
    authenticatedAt: Math.floor(Date.now() / 1000),
    verifiedEmail: email,
  });
  const session = await authenticateSession(runtime.db, result.credentials.sessionToken);
  return { id: result.user.id, session: session!.sessionId };
}
async function fixture() {
  const owner = await actor('owner@example.invalid');
  const recipient = await actor('recipient@example.invalid');
  const stranger = await actor('stranger@example.invalid');
  const spaces = createSpacesService({ db: runtime.db, assets: createAssetsService() });
  const command = {
    name: 'Synthetic shared space',
    timezone: 'UTC',
    defaultLocale: 'en' as const,
    baseAssetCode: 'EUR',
  };
  const shared = await spaces.create({ ...command, userId: owner.id });
  const personal = await spaces.create({ ...command, userId: recipient.id });
  if (!shared.ok || !personal.ok) throw new Error('fixture_failed');
  return {
    owner,
    recipient,
    stranger,
    spaces,
    space: shared.space.id,
    personal: personal.space.id,
    service: createInvitations(runtime.db, provider),
    id: randomUUID(),
  };
}
it('invites once, admits only the verified recipient as editor, preserves both spaces, and forbids onward invites', async () => {
  const f = await fixture();
  expect(await f.service.invite(f.owner.id, f.space, f.id, ' Recipient@example.invalid ')).toEqual({
    delivery: 'sent',
  });
  await f.service.invite(f.owner.id, f.space, f.id, 'recipient@example.invalid');
  expect(mail).toHaveBeenCalledTimes(1);
  expect(mail).toHaveBeenCalledWith('recipient@example.invalid', 'en');
  await expect(
    f.service.invite(f.owner.id, f.space, f.id, 'other@example.invalid'),
  ).rejects.toMatchObject({ code: 'idempotency_conflict' });
  expect((await f.service.inbox(f.recipient.id, f.recipient.session)).invitations).toHaveLength(1);
  expect((await f.service.inbox(f.stranger.id, f.stranger.session)).invitations).toHaveLength(0);
  await expect(
    f.service.accept(f.stranger.id, f.stranger.session, f.space, f.id),
  ).rejects.toMatchObject({ code: 'not_found' });
  expect(await f.spaces.readForActor(f.recipient.id, f.space)).toBeUndefined();
  await Promise.all([
    f.service.accept(f.recipient.id, f.recipient.session, f.space, f.id),
    f.service.accept(f.recipient.id, f.recipient.session, f.space, f.id),
  ]);
  expect(
    (await f.spaces.listForActor(f.recipient.id, { limit: 100 })).spaces.map((s) => s.id).sort(),
  ).toEqual([f.space, f.personal].sort());
  const view = await f.service.list(f.recipient.id, f.space);
  expect(view.role).toBe('editor');
  const authorized = await createSpaceAuthorizer({
    db: runtime.db,
    spaces: f.spaces,
    personalAccessTokens: {} as Parameters<typeof createSpaceAuthorizer>[0]['personalAccessTokens'],
    owner: () => f.recipient.id,
    bearer: () => undefined,
  })(
    {
      request: {} as FastifyRequest,
      financialSpaceId: f.space,
      requiredScopes: ['transactions:read', 'transactions:write'],
    },
    async (_trx, principal) => Promise.resolve(principal.allows('transactions:write')),
  );
  expect(authorized).toEqual({ ok: true, value: true });
  expect(view.invitations).toEqual([]);
  await expect(
    f.service.invite(f.recipient.id, f.space, randomUUID(), 'other@example.invalid'),
  ).rejects.toMatchObject({ code: 'not_found' });
  await expect(f.service.revoke(f.recipient.id, f.space, f.id)).rejects.toMatchObject({
    code: 'not_found',
  });
  const events = await withTenantContext(
    runtime.db,
    { actorId: f.owner.id, financialSpaceId: f.space },
    (trx) => trx.selectFrom('space_access_events').selectAll().execute(),
  );
  expect(events.map((e) => e.kind).sort()).toEqual(['accepted', 'invited']);
  expect(JSON.stringify(events)).not.toContain('@');
});
it('denies revoked, expired, wrong-space and idle-session invitations and confines recipient discovery to RLS context', async () => {
  const f = await fixture();
  await f.service.invite(f.owner.id, f.space, f.id, 'recipient@example.invalid');
  const invisible = await withTenantContext(runtime.db, { actorId: f.stranger.id }, (trx) =>
    trx.selectFrom('space_invitations').selectAll().execute(),
  );
  expect(invisible).toEqual([]);
  await expect(
    f.service.accept(f.recipient.id, f.recipient.session, f.personal, f.id),
  ).rejects.toMatchObject({ code: 'not_found' });
  await f.service.revoke(f.owner.id, f.space, f.id);
  await expect(
    f.service.accept(f.recipient.id, f.recipient.session, f.space, f.id),
  ).rejects.toMatchObject({ code: 'not_found' });
  const next = randomUUID();
  await f.service.invite(f.owner.id, f.space, next, 'recipient@example.invalid');
  await withSuperuser(database.superuserUrl, (client) =>
    client.query("UPDATE space_invitations SET expires_at=now()-interval '1 second' WHERE id=$1", [
      next,
    ]),
  );
  await expect(
    f.service.accept(f.recipient.id, f.recipient.session, f.space, next),
  ).rejects.toMatchObject({ code: 'not_found' });
  await withSuperuser(database.superuserUrl, (client) =>
    client.query("UPDATE sessions SET created_at=now()-interval '11 minutes' WHERE id=$1", [
      f.recipient.session,
    ]),
  );
  await expect(f.service.inbox(f.recipient.id, f.recipient.session)).resolves.toBeDefined();
  await withSuperuser(database.superuserUrl, (client) =>
    client.query("UPDATE sessions SET last_seen_at=now()-interval '25 hours' WHERE id=$1", [
      f.recipient.session,
    ]),
  );
  await expect(f.service.inbox(f.recipient.id, f.recipient.session)).rejects.toMatchObject({
    code: 'authentication_required',
  });
});
it('persists delivery failure, bounds resends, and rolls back a grant if its audit/outbox fails', async () => {
  const f = await fixture();
  mail.mockRejectedValueOnce(new Error('synthetic SMTP failure'));
  expect(await f.service.invite(f.owner.id, f.space, f.id, 'recipient@example.invalid')).toEqual({
    delivery: 'failed',
  });
  await expect(f.service.resend(f.owner.id, f.space, f.id)).rejects.toMatchObject({
    code: 'invitation_limit',
  });
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "UPDATE space_invitations SET last_sent_at=now()-interval '2 minutes' WHERE id=$1",
      [f.id],
    ),
  );
  expect(await f.service.resend(f.owner.id, f.space, f.id)).toEqual({ delivery: 'sent' });
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "ALTER TABLE space_access_events ADD CONSTRAINT synthetic_failure CHECK (kind <> 'accepted')",
    ),
  );
  await expect(
    f.service.accept(f.recipient.id, f.recipient.session, f.space, f.id),
  ).rejects.toThrow();
  expect(await f.spaces.readForActor(f.recipient.id, f.space)).toBeUndefined();
  expect((await f.service.inbox(f.recipient.id, f.recipient.session)).invitations).toHaveLength(1);
});
it('serializes cancellation with acceptance without a partial grant', async () => {
  const f = await fixture();
  await f.service.invite(f.owner.id, f.space, f.id, 'recipient@example.invalid');
  const results = await Promise.allSettled([
    f.service.revoke(f.owner.id, f.space, f.id),
    f.service.accept(f.recipient.id, f.recipient.session, f.space, f.id),
  ]);
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  const rows = await withTenantContext(
    runtime.db,
    { actorId: f.owner.id, financialSpaceId: f.space },
    (trx) => trx.selectFrom('space_invitations').selectAll().execute(),
  );
  expect(Boolean(rows[0]!.accepted_at)).not.toBe(Boolean(rows[0]!.revoked_at));
  expect(Boolean(await f.spaces.readForActor(f.recipient.id, f.space))).toBe(
    Boolean(rows[0]!.accepted_at),
  );
});

it('revokes one grant without deleting history, and requires a fresh invitation to restore access', async () => {
  const f = await fixture();
  await f.service.invite(f.owner.id, f.space, f.id, 'recipient@example.invalid');
  await f.service.accept(f.recipient.id, f.recipient.session, f.space, f.id);
  const accountId = randomUUID();
  const assetId = await withSuperuser(database.superuserUrl, async (client) => {
    const space = await client.query<{ base_asset_id: string }>(
      'SELECT base_asset_id FROM financial_spaces WHERE id=$1',
      [f.space],
    );
    const asset = space.rows[0]!.base_asset_id;
    await client.query(
      "INSERT INTO accounts(id,financial_space_id,name,account_type,accounting_role,asset_policy,asset_id) VALUES($1,$2,'Synthetic shared asset','generic','asset','single_asset',$3)",
      [accountId, f.space, asset],
    );
    return asset;
  });
  const openings = createAccountOpeningsService({
    db: runtime.db,
    spaces: f.spaces,
    assets: createAssetsService(),
    mutations: createMutationResults(),
    audit: createAuditWriter(),
    outbox: createOutboxWriter(),
    masterKey: randomBytes(32),
  });
  const command = { amount: { assetId, quantity: '12.34' }, effectiveDate: '2026-10-03' };
  const preview = await openings.preview({
    actorId: f.recipient.id,
    financialSpaceId: f.space,
    accountId,
    command,
  });
  if (!preview.ok || !preview.result.receipt) throw new Error('synthetic opening refused');
  const posted = await openings.commit({
    actorId: f.recipient.id,
    financialSpaceId: f.space,
    accountId,
    command: preview.result.command,
    receipt: preview.result.receipt,
    idempotencyKey: 'synthetic-shared-opening',
  });
  expect(posted.ok).toBe(true);
  const history = await withSuperuser(
    database.superuserUrl,
    async (client) =>
      (
        await client.query<Record<string, unknown>>(
          'SELECT * FROM journal_entry_revisions WHERE financial_space_id=$1 ORDER BY id',
          [f.space],
        )
      ).rows,
  );
  const before = (await f.service.list(f.owner.id, f.space)).members.find(
    (member) => member.user_id === f.recipient.id,
  )!;
  await Promise.all([
    f.service.revokeMember(f.owner.id, f.owner.session, f.space, f.recipient.id, before.access_id),
    f.service.revokeMember(f.owner.id, f.owner.session, f.space, f.recipient.id, before.access_id),
  ]);
  expect(await f.spaces.readForActor(f.recipient.id, f.space)).toBeUndefined();
  expect(await f.spaces.readForActor(f.recipient.id, f.personal)).toBeDefined();
  const retained = await withSuperuser(database.superuserUrl, async (client) => {
    const member = await client.query<{ id: string; departed_at: Date | null }>(
      'SELECT id, departed_at FROM financial_space_members WHERE financial_space_id=$1 AND user_id=$2',
      [f.space, f.recipient.id],
    );
    const audit = await client.query(
      "SELECT kind, target_user_id, access_id, invitation_id FROM space_access_events WHERE financial_space_id=$1 AND kind='member_revoked'",
      [f.space],
    );
    const invitation = await client.query<{ accepted_by: string | null }>(
      'SELECT accepted_by FROM space_invitations WHERE financial_space_id=$1 AND id=$2',
      [f.space, f.id],
    );
    return { member: member.rows[0]!, audit: audit.rows, invitation: invitation.rows[0]! };
  });
  expect(retained.member.departed_at).toBeTruthy();
  await withSuperuser(database.superuserUrl, async (client) => {
    expect(
      (
        await client.query<Record<string, unknown>>(
          'SELECT * FROM journal_entry_revisions WHERE financial_space_id=$1 ORDER BY id',
          [f.space],
        )
      ).rows,
    ).toEqual(history);
    expect(
      (
        await client.query(
          'SELECT quantity::text FROM postings WHERE financial_space_id=$1 AND account_id=$2',
          [f.space, accountId],
        )
      ).rows,
    ).toEqual([{ quantity: '1234' }]);
  });
  expect(retained.invitation.accepted_by).toBe(f.recipient.id);
  expect(retained.audit).toEqual([
    {
      kind: 'member_revoked',
      target_user_id: f.recipient.id,
      access_id: before.access_id,
      invitation_id: null,
    },
  ]);
  await expect(
    f.service.accept(f.recipient.id, f.recipient.session, f.space, f.id),
  ).rejects.toMatchObject({ code: 'not_found' });
  const fresh = randomUUID();
  await f.service.invite(f.owner.id, f.space, fresh, 'recipient@example.invalid');
  await f.service.accept(f.recipient.id, f.recipient.session, f.space, fresh);
  const after = (await f.service.list(f.owner.id, f.space)).members.find(
    (member) => member.user_id === f.recipient.id,
  )!;
  expect(after.access_id).not.toBe(before.access_id);
  await expect(
    f.service.revokeMember(f.owner.id, f.owner.session, f.space, f.recipient.id, before.access_id),
  ).rejects.toMatchObject({ code: 'precondition_failed' });
  expect(await f.spaces.readForActor(f.recipient.id, f.space)).toBeDefined();
  await withSuperuser(database.superuserUrl, async (client) => {
    const member = await client.query<{ id: string; departed_at: Date | null }>(
      'SELECT id, departed_at FROM financial_space_members WHERE financial_space_id=$1 AND user_id=$2',
      [f.space, f.recipient.id],
    );
    expect(member.rows[0]).toEqual({ id: retained.member.id, departed_at: null });
  });
});

it('requires the live owner session and exact space and grant for member revocation', async () => {
  const f = await fixture();
  await f.service.invite(f.owner.id, f.space, f.id, 'recipient@example.invalid');
  await f.service.accept(f.recipient.id, f.recipient.session, f.space, f.id);
  const grant = (await f.service.list(f.owner.id, f.space)).members.find(
    (member) => member.user_id === f.recipient.id,
  )!.access_id;
  await expect(
    f.service.revokeMember(f.owner.id, f.stranger.session, f.space, f.recipient.id, grant),
  ).rejects.toMatchObject({ code: 'authentication_required' });
  await expect(
    f.service.revokeMember(f.stranger.id, f.stranger.session, f.space, f.recipient.id, grant),
  ).rejects.toMatchObject({ code: 'not_found' });
  await expect(
    f.service.revokeMember(f.recipient.id, f.recipient.session, f.space, f.owner.id, grant),
  ).rejects.toMatchObject({ code: 'not_found' });
  await expect(
    f.service.revokeMember(f.owner.id, f.owner.session, f.personal, f.recipient.id, grant),
  ).rejects.toMatchObject({ code: 'not_found' });
  await expect(
    f.service.revokeMember(f.owner.id, f.owner.session, f.space, f.owner.id, grant),
  ).rejects.toMatchObject({ code: 'validation_failed' });
  await expect(
    f.service.revokeMember(f.owner.id, f.owner.session, f.space, f.recipient.id, randomUUID()),
  ).rejects.toMatchObject({ code: 'precondition_failed' });
  expect(await f.spaces.readForActor(f.recipient.id, f.space)).toBeDefined();
});

it('revokes only this member and space credentials, retains their rows, and blocks new grants until reinvited', async () => {
  const f = await fixture();
  await f.service.invite(f.owner.id, f.space, f.id, 'recipient@example.invalid');
  await f.service.accept(f.recipient.id, f.recipient.session, f.space, f.id);
  const createCredentials = (actorId: string, financialSpaceId: string) =>
    withTenantContext(runtime.db, { actorId, financialSpaceId }, async (trx) => {
      const pat = await trx
        .insertInto('personal_access_tokens')
        .values({
          financial_space_id: financialSpaceId,
          created_by: actorId,
          public_prefix: randomBytes(12).toString('base64url'),
          token_digest: randomBytes(32),
          scopes: ['accounts:read'],
          expires_at: null,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const ai = await trx
        .insertInto('ai_connections')
        .values({
          financial_space_id: financialSpaceId,
          actor_id: actorId,
          client_id: 'valtally-cli',
          issuer,
          can_write: false,
          personal_access_token_id: pat.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return { pat: pat.id, ai: ai.id };
    });
  const shared = await createCredentials(f.recipient.id, f.space);
  const personal = await createCredentials(f.recipient.id, f.personal);
  const owner = await createCredentials(f.owner.id, f.space);
  const grant = (await f.service.list(f.owner.id, f.space)).members.find(
    (member) => member.user_id === f.recipient.id,
  )!.access_id;
  // Failing the immutable event must also roll back membership and credentials.
  await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      "ALTER TABLE space_access_events ADD CONSTRAINT synthetic_failure CHECK (kind <> 'member_revoked')",
    ),
  );
  await expect(
    f.service.revokeMember(f.owner.id, f.owner.session, f.space, f.recipient.id, grant),
  ).rejects.toThrow();
  expect(await f.spaces.readForActor(f.recipient.id, f.space)).toBeDefined();
  await withSuperuser(database.superuserUrl, async (client) => {
    expect(
      (
        await client.query<{ revoked_at: Date | null }>(
          'SELECT revoked_at FROM personal_access_tokens WHERE id=$1',
          [shared.pat],
        )
      ).rows[0]!.revoked_at,
    ).toBeNull();
    expect(
      (
        await client.query<{ revoked_at: Date | null }>(
          'SELECT revoked_at FROM ai_connections WHERE id=$1',
          [shared.ai],
        )
      ).rows[0]!.revoked_at,
    ).toBeNull();
    await client.query('ALTER TABLE space_access_events DROP CONSTRAINT synthetic_failure');
  });
  await f.service.revokeMember(f.owner.id, f.owner.session, f.space, f.recipient.id, grant);
  await expect(createCredentials(f.recipient.id, f.space)).rejects.toMatchObject({ code: '23514' });
  await withSuperuser(database.superuserUrl, async (client) => {
    for (const [ids, revoked] of [
      [shared, true],
      [personal, false],
      [owner, false],
    ] as const) {
      expect(
        (
          await client.query(
            'SELECT revoked_at IS NOT NULL AS revoked FROM personal_access_tokens WHERE id=$1',
            [ids.pat],
          )
        ).rows,
      ).toEqual([{ revoked }]);
      expect(
        (
          await client.query(
            'SELECT revoked_at IS NOT NULL AS revoked FROM ai_connections WHERE id=$1',
            [ids.ai],
          )
        ).rows,
      ).toEqual([{ revoked }]);
    }
  });
  const fresh = randomUUID();
  await f.service.invite(f.owner.id, f.space, fresh, 'recipient@example.invalid');
  await f.service.accept(f.recipient.id, f.recipient.session, f.space, fresh);
  await withSuperuser(database.superuserUrl, async (client) => {
    expect(
      (
        await client.query(
          'SELECT revoked_at IS NOT NULL AS revoked FROM personal_access_tokens WHERE id=$1',
          [shared.pat],
        )
      ).rows,
    ).toEqual([{ revoked: true }]);
    expect(
      (
        await client.query(
          'SELECT revoked_at IS NOT NULL AS revoked FROM ai_connections WHERE id=$1',
          [shared.ai],
        )
      ).rows,
    ).toEqual([{ revoked: true }]);
  });
});

it('does not let an earlier pending invitation restore departed access, or transfer ownership to a departed member', async () => {
  const f = await fixture();
  await f.service.invite(f.owner.id, f.space, f.id, 'recipient@example.invalid');
  await f.service.accept(f.recipient.id, f.recipient.session, f.space, f.id);
  const old = randomUUID();
  await f.service.invite(f.owner.id, f.space, old, 'recipient@example.invalid');
  const grant = (await f.service.list(f.owner.id, f.space)).members.find(
    (member) => member.user_id === f.recipient.id,
  )!.access_id;
  await f.service.revokeMember(f.owner.id, f.owner.session, f.space, f.recipient.id, grant);
  await expect(
    f.service.accept(f.recipient.id, f.recipient.session, f.space, old),
  ).rejects.toMatchObject({ code: 'not_found' });
  const deletion = createAccountDeletion(runtime.db);
  await expect(
    deletion.transfer(
      { userId: f.owner.id, sessionId: f.owner.session, csrfTokenHash: 'synthetic' },
      f.space,
      f.recipient.id,
    ),
  ).rejects.toMatchObject({ code: 'not_found' });
  await f.service.revoke(f.owner.id, f.space, old);
  const fresh = randomUUID();
  await f.service.invite(f.owner.id, f.space, fresh, 'recipient@example.invalid');
  await f.service.accept(f.recipient.id, f.recipient.session, f.space, fresh);
  const current = (await f.service.list(f.owner.id, f.space)).members.find(
    (member) => member.user_id === f.recipient.id,
  )!.access_id;
  const results = await Promise.allSettled([
    deletion.transfer(
      { userId: f.owner.id, sessionId: f.owner.session, csrfTokenHash: 'synthetic' },
      f.space,
      f.recipient.id,
    ),
    f.service.revokeMember(f.owner.id, f.owner.session, f.space, f.recipient.id, current),
  ]);
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  const roster = await f.service.list(f.owner.id, f.space);
  expect(roster.members.filter((member) => member.role === 'owner')).toHaveLength(1);
});

async function waitForBlockedQuery(fragment: string) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const blocked = await withSuperuser(database.superuserUrl, (client) =>
      client.query<{ waiting: boolean }>(
        "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND position($1 in query)>0) AS waiting",
        [fragment],
      ),
    );
    if (blocked.rows[0]?.waiting) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Synthetic lock barrier timed out');
}

it('serializes an existing AI replacement before departure without a credential/member deadlock', async () => {
  const f = await fixture();
  await f.service.invite(f.owner.id, f.space, f.id, 'recipient@example.invalid');
  await f.service.accept(f.recipient.id, f.recipient.session, f.space, f.id);
  const access = (await f.service.list(f.owner.id, f.space)).members.find(
    (member) => member.user_id === f.recipient.id,
  )!.access_id;
  const grants = createAiConnections(runtime.db, f.spaces, {
    ...provider,
    mcp: {
      clients: [{ id: 'valtally-cli', name: 'Synthetic' }],
      resource: provider.publicOrigin + '/mcp',
      verify: () => Promise.reject(new Error('Synthetic transport is unused')),
    },
  });
  const command = {
    actorId: f.recipient.id,
    sessionId: f.recipient.session,
    financialSpaceId: f.space,
    clientId: 'valtally-cli',
    correlationId: randomUUID(),
  };
  await grants.connect({ ...command, canWrite: false });
  const barrier = BigInt('0x' + randomBytes(6).toString('hex')).toString();
  await withSuperuser(database.superuserUrl, async (client) => {
    const pending: Promise<unknown>[] = [];
    await client.query('SELECT pg_advisory_lock($1::bigint)', [barrier]);
    try {
      // Pause after replacement has locked its old AI row, before its new row's
      // active-membership trigger. The old root/member-first order deadlocks here.
      await client.query(
        `CREATE FUNCTION synthetic_ai_replace_barrier() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL THEN PERFORM pg_advisory_xact_lock(${barrier}); END IF; RETURN NEW; END $$`,
      );
      await client.query(
        'CREATE TRIGGER synthetic_ai_replace_barrier BEFORE UPDATE OF revoked_at ON ai_connections FOR EACH ROW EXECUTE FUNCTION synthetic_ai_replace_barrier()',
      );
      const replacement = grants.connect({ ...command, canWrite: true }).then(
        () => ({ ok: true }),
        (error: unknown) => ({ error }),
      );
      pending.push(replacement);
      await waitForBlockedQuery('update "ai_connections"');
      const revoke = f.service
        .revokeMember(f.owner.id, f.owner.session, f.space, f.recipient.id, access)
        .then(
          () => ({ ok: true }),
          (error: unknown) => ({ error }),
        );
      pending.push(revoke);
      await waitForBlockedQuery('valtally_revoke_space_member');
      await client.query('SELECT pg_advisory_unlock($1::bigint)', [barrier]);
      expect(await replacement).toEqual({ ok: true });
      expect(await revoke).toEqual({ ok: true });
      expect(
        (
          await client.query(
            'SELECT count(*)::int AS active FROM ai_connections WHERE financial_space_id=$1 AND actor_id=$2 AND revoked_at IS NULL',
            [f.space, f.recipient.id],
          )
        ).rows,
      ).toEqual([{ active: 0 }]);
      expect(
        (
          await client.query(
            "SELECT count(*)::int AS events FROM space_access_events WHERE financial_space_id=$1 AND kind='member_revoked'",
            [f.space],
          )
        ).rows,
      ).toEqual([{ events: 1 }]);
    } finally {
      await client.query('SELECT pg_advisory_unlock($1::bigint)', [barrier]);
      await Promise.allSettled(pending);
    }
  });
});

it('retries a late grant rescan instead of deadlocking with its delegated root update', async () => {
  const f = await fixture();
  await f.service.invite(f.owner.id, f.space, f.id, 'recipient@example.invalid');
  await f.service.accept(f.recipient.id, f.recipient.session, f.space, f.id);
  const access = (await f.service.list(f.owner.id, f.space)).members.find(
    (member) => member.user_id === f.recipient.id,
  )!.access_id;
  const grants = createAiConnections(runtime.db, f.spaces, {
    ...provider,
    mcp: {
      clients: [{ id: 'valtally-cli', name: 'Synthetic' }],
      resource: provider.publicOrigin + '/mcp',
      verify: () => Promise.reject(new Error('Synthetic transport is unused')),
    },
  });
  await withSuperuser(database.superuserUrl, async (client) => {
    const pending: Promise<unknown>[] = [];
    await client.query('BEGIN');
    try {
      // Let FK KEY SHARE checks pass while holding revocation between its empty
      // credential pre-scan and its root lock.
      await client.query('SELECT id FROM financial_spaces WHERE id=$1 FOR NO KEY UPDATE', [
        f.space,
      ]);
      const revoke = f.service
        .revokeMember(f.owner.id, f.owner.session, f.space, f.recipient.id, access)
        .then(
          () => ({ ok: true }),
          (error: unknown) => ({ error }),
        );
      pending.push(revoke);
      await waitForBlockedQuery('valtally_revoke_space_member');
      await grants.connect({
        actorId: f.recipient.id,
        sessionId: f.recipient.session,
        financialSpaceId: f.space,
        clientId: 'valtally-cli',
        correlationId: randomUUID(),
        canWrite: true,
      });
      const subject = (
        await client.query<{ identity_subject: string }>(
          'SELECT identity_subject FROM users WHERE id=$1',
          [f.recipient.id],
        )
      ).rows[0]!.identity_subject;
      const use = grants
        .authorize(
          {
            issuer,
            subject,
            sessionId: 'synthetic-provider-session',
            clientId: 'valtally-cli',
            issuedAt: Math.ceil(Date.now() / 1000),
            expiresAt: Math.ceil(Date.now() / 1000) + 300,
            scopes: ['valtally.read', 'valtally.write'],
          },
          true,
          async (trx) => {
            // Same lock as setAssetRate / lockSpaceMetadata in a delegated transaction.
            await trx
              .selectFrom('financial_spaces')
              .select('id')
              .where('id', '=', f.space)
              .forUpdate()
              .executeTakeFirstOrThrow();
            return true;
          },
        )
        .then(
          (value) => ({ value }),
          (error: unknown) => ({ error }),
        );
      pending.push(use);
      await waitForBlockedQuery('select "id" from "financial_spaces"');
      await client.query('COMMIT');
      expect(await use).toEqual({ value: true });
      expect(await revoke).toEqual({ ok: true });
      expect(
        (
          await client.query(
            'SELECT count(*)::int AS active FROM ai_connections WHERE financial_space_id=$1 AND actor_id=$2 AND revoked_at IS NULL',
            [f.space, f.recipient.id],
          )
        ).rows,
      ).toEqual([{ active: 0 }]);
      expect(
        (
          await client.query(
            "SELECT count(*)::int AS events FROM space_access_events WHERE financial_space_id=$1 AND kind='member_revoked'",
            [f.space],
          )
        ).rows,
      ).toEqual([{ events: 1 }]);
    } finally {
      await client.query('ROLLBACK');
      await Promise.allSettled(pending);
    }
  });
});
