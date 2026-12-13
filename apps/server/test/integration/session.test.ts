import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  createAccessService,
  type AccessService,
  type PublicUser,
} from '../../src/access/service.js';
import { hashToken } from '../../src/access/tokens.js';
import { LIMITS } from '../../src/limits.js';
import {
  createMigrationDatabase,
  createRuntimeDatabase,
  type Database,
} from '../../src/database.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import { createTestDatabase, withSuperuser, type TestDatabase } from './helpers/postgres.js';

const discardDatabaseErrors = { error() {} };

const USERNAME = 'owner';
const PASSWORD = 'synthetic-owner-passphrase';
const WRONG_PASSWORD = 'synthetic-wrong-passphrase';
const ADDRESS = '203.0.113.7';
const OTHER_ADDRESS = '203.0.113.8';

let database: TestDatabase;
let runtime: Database;
let service: AccessService;
let secretDirectory: string;
let owner: PublicUser;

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
  secretDirectory = await mkdtemp(join(tmpdir(), 'valtally-setup-'));
  runtime = createRuntimeDatabase(database.runtimeUrl, discardDatabaseErrors);
  service = createAccessService({
    db: runtime.db,
    setupSecretPath: join(secretDirectory, 'setup-secret'),
  });
  const created = await service.bootstrapOwner({
    username: USERNAME,
    password: PASSWORD,
    loopback: true,
  });
  if (!created.ok) {
    throw new Error('the fixture owner could not be created');
  }
  owner = created.user;
});

afterEach(async () => {
  await runtime.close();
  await rm(secretDirectory, { recursive: true, force: true });
  await database.drop();
});

function logIn(overrides?: {
  readonly password?: string;
  readonly clientAddress?: string;
  readonly username?: string;
  readonly replacesSessionId?: string | undefined;
}) {
  return service.logIn({
    username: overrides?.username ?? USERNAME,
    password: overrides?.password ?? PASSWORD,
    clientAddress: overrides?.clientAddress ?? ADDRESS,
    replacesSessionId: overrides?.replacesSessionId,
  });
}

async function successfulLogin(overrides?: Parameters<typeof logIn>[0]) {
  const outcome = await logIn(overrides);
  if (!outcome.ok) {
    throw new Error('expected the login to succeed');
  }
  return outcome;
}

async function ageSession(column: string, interval: string): Promise<void> {
  await withSuperuser(database.superuserUrl, async (client) => {
    await client.query(`UPDATE public.sessions SET ${column} = now() - $1::interval`, [interval]);
  });
}

describe('signing in', () => {
  it('issues a session for the right credentials', async () => {
    const outcome = await successfulLogin();

    expect(outcome.user).toEqual(owner);
    expect(outcome.credentials.sessionToken.length > 0).toBe(true);
    expect(outcome.credentials.csrfToken.length > 0).toBe(true);
  });

  it('stores only digests of the values it hands to the browser', async () => {
    const { credentials } = await successfulLogin();

    const stored = await withSuperuser(database.superuserUrl, async (client) =>
      client.query<{ token_hash: string; csrf_token_hash: string }>(
        'SELECT token_hash, csrf_token_hash FROM public.sessions ORDER BY created_at DESC LIMIT 1',
      ),
    );

    expect(stored.rows[0]?.token_hash).toBe(hashToken(credentials.sessionToken));
    expect(stored.rows[0]?.csrf_token_hash).toBe(hashToken(credentials.csrfToken));
    expect(stored.rows[0]?.token_hash.includes(credentials.sessionToken)).toBe(false);
  });

  it('refuses a wrong password', async () => {
    const outcome = await logIn({ password: WRONG_PASSWORD });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.failure.kind).toBe('authentication_failed');
  });

  it('answers an unknown account exactly as it answers a wrong password', async () => {
    const unknown = await logIn({ username: 'nobody', password: WRONG_PASSWORD });

    expect(unknown.ok).toBe(false);
    if (unknown.ok) return;
    expect(unknown.failure.kind).toBe('authentication_failed');
  });

  it('rotates the session it was given, so a fixed cookie cannot survive login', async () => {
    const first = await successfulLogin();
    const before = await service.authenticate(first.credentials.sessionToken);
    expect(before === undefined).toBe(false);

    const second = await successfulLogin({ replacesSessionId: before?.sessionId });

    expect(await service.authenticate(first.credentials.sessionToken)).toBeUndefined();
    expect(await service.authenticate(second.credentials.sessionToken)).toBeDefined();
  });

  it('leaves another device signed in when no session is presented', async () => {
    const first = await successfulLogin();
    const second = await successfulLogin();

    expect(await service.authenticate(first.credentials.sessionToken)).toBeDefined();
    expect(await service.authenticate(second.credentials.sessionToken)).toBeDefined();
  });
});

describe('an established session', () => {
  it('treats password login as recent authentication', async () => {
    const { credentials } = await successfulLogin();
    const session = await service.authenticate(credentials.sessionToken);

    const recent = await withSuperuser(database.superuserUrl, async (client) =>
      client.query<{ recent: boolean }>(
        `SELECT recent_password_authenticated_at > now() - interval '15 minutes' AS recent
           FROM public.sessions WHERE id = $1`,
        [session?.sessionId],
      ),
    );

    expect(recent.rows[0]).toEqual({ recent: true });
  });

  it.each([
    ['missing', null],
    ['stale', new Date('2000-01-01T00:00:00Z')],
  ])(
    'refreshes %s recent-authentication state with the current password',
    async (_label, value) => {
      const { credentials } = await successfulLogin();
      const session = await service.authenticate(credentials.sessionToken);
      await withSuperuser(database.superuserUrl, async (client) => {
        await client.query(
          'UPDATE public.sessions SET recent_password_authenticated_at = $1 WHERE id = $2',
          [value, session?.sessionId],
        );
      });

      const outcome = await service.reauthenticate({
        sessionId: session?.sessionId ?? '',
        userId: owner.id,
        password: PASSWORD,
        clientAddress: ADDRESS,
      });

      expect(outcome).toEqual({ ok: true });
    },
  );

  it('answers a wrong reauthentication password generically and leaves the state stale', async () => {
    const { credentials } = await successfulLogin();
    const session = await service.authenticate(credentials.sessionToken);
    await withSuperuser(database.superuserUrl, async (client) => {
      await client.query(
        `UPDATE public.sessions
            SET recent_password_authenticated_at = now() - interval '16 minutes'
          WHERE id = $1`,
        [session?.sessionId],
      );
    });

    const outcome = await service.reauthenticate({
      sessionId: session?.sessionId ?? '',
      userId: owner.id,
      password: WRONG_PASSWORD,
      clientAddress: ADDRESS,
    });

    expect(outcome).toEqual({ ok: false, failure: { kind: 'authentication_failed' } });
    const stillStale = await withSuperuser(database.superuserUrl, async (client) =>
      client.query<{ stale: boolean }>(
        `SELECT recent_password_authenticated_at < now() - interval '15 minutes' AS stale
           FROM public.sessions WHERE id = $1`,
        [session?.sessionId],
      ),
    );
    expect(stillStale.rows[0]).toEqual({ stale: true });
  });

  it('authenticates its owner and exposes the bound CSRF digest', async () => {
    const { credentials } = await successfulLogin();

    const session = await service.authenticate(credentials.sessionToken);

    expect(session?.userId).toBe(owner.id);
    expect(session?.csrfTokenHash).toBe(hashToken(credentials.csrfToken));
  });

  it('rejects a token that was never issued', async () => {
    expect(await service.authenticate('a-token-that-was-never-issued')).toBeUndefined();
  });

  it('slides the idle window forward on use', async () => {
    const { credentials } = await successfulLogin();
    await ageSession('last_seen_at', '23 hours');

    expect(await service.authenticate(credentials.sessionToken)).toBeDefined();
    await ageSession('last_seen_at', '23 hours');
    expect(await service.authenticate(credentials.sessionToken)).toBeDefined();
  });

  it('expires after the idle limit', async () => {
    const { credentials } = await successfulLogin();

    await ageSession('last_seen_at', `${LIMITS.session.idleSeconds + 60} seconds`);

    expect(await service.authenticate(credentials.sessionToken)).toBeUndefined();
  });

  it('expires at the absolute limit however recently it was used', async () => {
    const { credentials } = await successfulLogin();

    await withSuperuser(database.superuserUrl, async (client) => {
      await client.query(
        "UPDATE public.sessions SET absolute_expires_at = now() - interval '1 second', last_seen_at = now()",
      );
    });

    expect(await service.authenticate(credentials.sessionToken)).toBeUndefined();
  });

  it('stops authenticating after an explicit sign-out', async () => {
    const { credentials } = await successfulLogin();
    const session = await service.authenticate(credentials.sessionToken);

    await service.logOut(session?.sessionId ?? '');

    expect(await service.authenticate(credentials.sessionToken)).toBeUndefined();
  });

  it('records the revocation rather than erasing the session', async () => {
    const { credentials } = await successfulLogin();
    const session = await service.authenticate(credentials.sessionToken);

    await service.logOut(session?.sessionId ?? '');

    const stored = await withSuperuser(database.superuserUrl, async (client) =>
      client.query<{ revoked: boolean }>(
        'SELECT revoked_at IS NOT NULL AS revoked FROM public.sessions WHERE id = $1',
        [session?.sessionId],
      ),
    );
    expect(stored.rows[0]?.revoked).toBe(true);
  });
});

describe('login throttling', () => {
  async function failRepeatedly(times: number, clientAddress = ADDRESS): Promise<void> {
    for (let attempt = 0; attempt < times; attempt += 1) {
      await logIn({ password: WRONG_PASSWORD, clientAddress });
    }
  }

  it('allows the configured number of failures before locking', async () => {
    await failRepeatedly(LIMITS.loginFailures.limit);

    const outcome = await logIn({ password: WRONG_PASSWORD });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.failure.kind).toBe('rate_limited');
  });

  it('reports how long the caller must wait', async () => {
    await failRepeatedly(LIMITS.loginFailures.limit + 1);

    const outcome = await logIn();

    expect(outcome.ok).toBe(false);
    if (outcome.ok || outcome.failure.kind !== 'rate_limited') return;
    expect(outcome.failure.retryAfterSeconds > 0).toBe(true);
    expect(outcome.failure.retryAfterSeconds <= LIMITS.loginFailures.cooldownMaxSeconds).toBe(true);
  });

  it('refuses the right password too while the account is locked', async () => {
    await failRepeatedly(LIMITS.loginFailures.limit + 1);

    const outcome = await logIn({ clientAddress: OTHER_ADDRESS });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.failure.kind).toBe('rate_limited');
  });

  it('locks the client address as well as the account', async () => {
    await failRepeatedly(LIMITS.loginFailures.limit + 1, ADDRESS);

    const outcome = await logIn({ username: 'someone-else', clientAddress: ADDRESS });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.failure.kind).toBe('rate_limited');
  });

  it('clears the counters after a successful sign-in', async () => {
    await failRepeatedly(LIMITS.loginFailures.limit - 1);

    await successfulLogin();

    const remaining = await withSuperuser(database.superuserUrl, async (client) =>
      client.query('SELECT 1 FROM public.login_throttle'),
    );
    expect(remaining.rowCount).toBe(0);
  });

  it('retains neither the account name nor the client address in clear text', async () => {
    await failRepeatedly(1);

    const stored = await withSuperuser(database.superuserUrl, async (client) =>
      client.query<{ scope: string; subject_hash: string }>(
        'SELECT scope, subject_hash FROM public.login_throttle ORDER BY scope',
      ),
    );

    expect(stored.rows.map((row) => row.scope)).toEqual(['account', 'address']);
    for (const row of stored.rows) {
      expect(/^[0-9a-f]{64}$/.test(row.subject_hash)).toBe(true);
      expect(row.subject_hash.includes(USERNAME)).toBe(false);
      expect(row.subject_hash.includes(ADDRESS)).toBe(false);
    }
  });
});
