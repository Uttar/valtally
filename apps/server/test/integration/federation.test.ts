import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createFederatedAccess } from '../../src/access/federation.js';
import { hashToken } from '../../src/access/tokens.js';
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
import { createOriginalInstallation, productionMigrationsDirectory } from './helpers/fixtures.js';
import { createTestDatabase, withSuperuser, type TestDatabase } from './helpers/postgres.js';
import type { VerifiedIdentity } from '../../identity-provider.js';

const issuer = 'https://identity.synthetic.invalid/realms/valtally';
const silent = { error() {} };
let database: TestDatabase;
let runtime: Database;
let localOwner = '';
let access: ReturnType<typeof createFederatedAccess>;
const identity = (subject = randomUUID()): VerifiedIdentity => ({
  issuer,
  subject,
  providerSessionId: randomUUID(),
  authenticatedAt: Math.floor(Date.now() / 1000),
});
beforeEach(async () => {
  database = await createTestDatabase();
  const migration = createMigrationDatabase(database.migrationUrl, silent);
  try {
    const catalog = await loadMigrationCatalog(productionMigrationsDirectory());
    await createOriginalInstallation(database);
    localOwner = await withSuperuser(database.superuserUrl, async (client) => {
      const row = await client.query<{ id: string }>(
        "INSERT INTO users (username, password_hash, is_owner) VALUES ('synthetic-owner', '$argon2id$synthetic', true) RETURNING id",
      );
      const id = row.rows[0]!.id;
      await client.query(
        "INSERT INTO sessions (user_id, token_hash, csrf_token_hash, absolute_expires_at) VALUES ($1, $2, $3, now() + interval '1 day')",
        [id, hashToken('synthetic-owner-session'), hashToken('synthetic-csrf')],
      );
      return id;
    });
    await migrateToLatest(migration.db, catalog);
  } finally {
    await migration.close();
  }
  runtime = createRuntimeDatabase(database.runtimeUrl, silent);
  access = createFederatedAccess(runtime.db, issuer);
});
afterEach(async () => {
  await runtime.close();
  await database.drop();
});

it('serializes first sign-in by subject and keeps two accounts and spaces isolated', async () => {
  const first = identity();
  const [a, repeated, b] = await Promise.all([
    access.signIn(first),
    access.signIn(first),
    access.signIn(identity()),
  ]);
  expect(a.user.id).toBe(repeated.user.id);
  expect([a.created, repeated.created].filter(Boolean)).toHaveLength(1);
  expect(b.created).toBe(true);
  expect(a.user.id).not.toBe(b.user.id);
  const spaces = createSpacesService({ db: runtime.db, assets: createAssetsService() });
  const command = {
    name: 'Synthetic space',
    timezone: 'UTC',
    defaultLocale: 'en' as const,
    baseAssetCode: 'EUR',
  };
  const results = await Promise.all([
    spaces.create({ ...command, userId: a.user.id }),
    spaces.create({ ...command, userId: a.user.id }),
    spaces.create({ ...command, userId: b.user.id }),
  ]);
  expect(results.slice(0, 2).filter((r) => r.ok)).toHaveLength(1);
  expect(results[2]?.ok).toBe(true);
  const ownA = await spaces.listForActor(a.user.id, { limit: 10 });
  const ownB = await spaces.listForActor(b.user.id, { limit: 10 });
  expect(ownA.spaces).toHaveLength(1);
  expect(ownB.spaces).toHaveLength(1);
  expect(await spaces.readForActor(a.user.id, ownB.spaces[0]!.id)).toBeUndefined();
  expect(await spaces.readForActor(b.user.id, ownA.spaces[0]!.id)).toBeUndefined();
  const accounts = await withSuperuser(database.superuserUrl, (client) =>
    client.query(
      'SELECT password_hash, is_owner FROM users WHERE identity_issuer IS NOT NULL ORDER BY id',
    ),
  );
  expect(accounts.rows).toEqual([
    { password_hash: null, is_owner: false },
    { password_hash: null, is_owner: false },
  ]);
});

it('exposes only the verified email stored on the authenticated session for support context', async () => {
  const verified = await access.signIn({ ...identity(), verifiedEmail: 'sender@example.invalid' });
  expect(await authenticateSession(runtime.db, verified.credentials.sessionToken)).toMatchObject({
    userId: verified.user.id,
    verifiedEmail: 'sender@example.invalid',
  });
  const withoutEmail = await access.signIn(identity());
  expect(
    await authenticateSession(runtime.db, withoutEmail.credentials.sessionToken),
  ).not.toHaveProperty('verifiedEmail');
  expect(await authenticateSession(runtime.db, 'synthetic-owner-session')).not.toHaveProperty(
    'verifiedEmail',
  );
});

it('revokes only the named provider session and refuses a callback racing with logout', async () => {
  const initial = identity();
  const other = { ...initial, providerSessionId: randomUUID() };
  const [first, second] = await Promise.all([access.signIn(initial), access.signIn(other)]);
  const event = {
    issuer,
    subject: initial.subject,
    providerSessionId: initial.providerSessionId,
    eventId: randomUUID(),
    issuedAt: initial.authenticatedAt,
  };
  await Promise.all([access.logout(event), access.signIn(initial).catch(() => undefined)]);
  await access.logout(event); // delivery replay remains idempotent
  expect(await authenticateSession(runtime.db, first.credentials.sessionToken)).toBeUndefined();
  expect(await authenticateSession(runtime.db, second.credentials.sessionToken)).toBeDefined();
  await expect(access.signIn(initial)).rejects.toThrow('identity_session_revoked');
  const live = await withSuperuser(database.superuserUrl, (client) =>
    client.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM sessions WHERE identity_session_id = $1 AND revoked_at IS NULL',
      [initial.providerSessionId],
    ),
  );
  expect(live.rows[0]?.count).toBe('0');
});

it('requires the same identity and fresh authentication, then rotates the application session', async () => {
  const initial = identity();
  const established = await access.signIn(initial);
  const current = (await authenticateSession(runtime.db, established.credentials.sessionToken))!;
  expect(current.recentIdentityAuthentication).toBe(false);
  await expect(access.reauthenticate(initial, current.sessionId, current.userId)).rejects.toThrow(
    'identity_reauthentication_required',
  );
  await expect(
    access.reauthenticate(identity(), current.sessionId, current.userId),
  ).rejects.toThrow('identity_mismatch');
  await expect(
    access.reauthenticate(
      { ...initial, confirmedAt: initial.authenticatedAt - 300 },
      current.sessionId,
      current.userId,
    ),
  ).rejects.toThrow('identity_reauthentication_required');
  const rotated = await access.reauthenticate(
    { ...initial, confirmedAt: initial.authenticatedAt - 120 },
    current.sessionId,
    current.userId,
  );
  expect(
    await authenticateSession(runtime.db, established.credentials.sessionToken),
  ).toBeUndefined();
  expect(await authenticateSession(runtime.db, rotated.sessionToken)).toMatchObject({
    userId: current.userId,
    recentIdentityAuthentication: true,
  });
});

it('preserves the existing owner and password session across the baseline transition', async () => {
  const managed = await access.signIn(identity());
  expect(managed.user.id).not.toBe(localOwner);
  const row = await runtime.db
    .selectFrom('users')
    .select(['password_hash', 'identity_issuer', 'is_owner'])
    .where('id', '=', localOwner)
    .executeTakeFirstOrThrow();
  expect(row).toEqual({
    password_hash: '$argon2id$synthetic',
    identity_issuer: null,
    is_owner: true,
  });
  expect(await authenticateSession(runtime.db, 'synthetic-owner-session')).toMatchObject({
    userId: localOwner,
  });
});
