import { randomBytes } from 'node:crypto';
import { createLocalAgentService } from '../../src/access/local-agent.js';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createAccessService, type AccessService } from '../../src/access/service.js';
import { refreshSetupAuthority } from '../../src/access/setup-authority.js';
import { hashToken } from '../../src/access/tokens.js';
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

// Synthetic throughout. Nothing here is or resembles a usable credential.
const USERNAME = 'owner';
const PASSWORD = 'synthetic-owner-passphrase';

let database: TestDatabase;
let runtime: Database;
let service: AccessService;
let secretDirectory: string;
let setupSecretPath: string;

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
  setupSecretPath = join(secretDirectory, 'setup-secret');
  runtime = createRuntimeDatabase(database.runtimeUrl, discardDatabaseErrors);
  service = createAccessService({ db: runtime.db, setupSecretPath });
});

afterEach(async () => {
  await runtime.close();
  await rm(secretDirectory, { recursive: true, force: true });
  await database.drop();
});

async function issueSetupSecret(): Promise<string> {
  await refreshSetupAuthority(runtime.db, setupSecretPath);
  return (await readFile(setupSecretPath, 'utf8')).trim();
}

async function countUsers(): Promise<number> {
  const result = await withSuperuser(database.superuserUrl, async (client) =>
    client.query<{ count: string }>('SELECT count(*)::text AS count FROM public.users'),
  );
  return Number(result.rows[0]?.count);
}

async function countSessions(): Promise<number> {
  const result = await withSuperuser(database.superuserUrl, async (client) =>
    client.query<{ count: string }>('SELECT count(*)::text AS count FROM public.sessions'),
  );
  return Number(result.rows[0]?.count);
}

function bootstrap(overrides: {
  readonly setupSecret?: string | undefined;
  readonly loopback?: boolean;
  readonly username?: string;
  readonly password?: string;
}) {
  return service.bootstrapOwner({
    username: overrides.username ?? USERNAME,
    password: overrides.password ?? PASSWORD,
    setupSecret: overrides.setupSecret,
    loopback: overrides.loopback ?? false,
  });
}

describe('the one-time setup authority', () => {
  it('writes the secret to an owner-only file and stores only its digest', async () => {
    const secret = await issueSetupSecret();

    expect((await stat(setupSecretPath)).mode & 0o777).toBe(0o600);
    const stored = await withSuperuser(database.superuserUrl, async (client) =>
      client.query<{ secret_hash: string }>('SELECT secret_hash FROM public.setup_secrets'),
    );
    expect(stored.rows).toEqual([{ secret_hash: hashToken(secret) }]);
    expect(stored.rows[0]?.secret_hash.includes(secret)).toBe(false);
  });

  it('replaces the secret on every refresh, so a restart re-issues rather than strands', async () => {
    const first = await issueSetupSecret();
    const second = await issueSetupSecret();

    expect(first === second).toBe(false);
    expect((await bootstrap({ setupSecret: first })).ok).toBe(false);
    expect((await bootstrap({ setupSecret: second })).ok).toBe(true);
  });

  it('withdraws the authority entirely once an owner exists', async () => {
    await bootstrap({ setupSecret: await issueSetupSecret() });

    await refreshSetupAuthority(runtime.db, setupSecretPath);

    await expect(stat(setupSecretPath)).rejects.toThrow();
    const stored = await withSuperuser(database.superuserUrl, async (client) =>
      client.query('SELECT 1 FROM public.setup_secrets'),
    );
    expect(stored.rowCount).toBe(0);
  });
});

describe('bootstrapping the one owner', () => {
  it('creates the owner and a session when the setup secret is presented', async () => {
    const outcome = await bootstrap({ setupSecret: await issueSetupSecret() });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.user.username).toBe(USERNAME);
    expect(outcome.credentials.sessionToken.length > 0).toBe(true);
    expect(outcome.credentials.csrfToken.length > 0).toBe(true);
    expect(await countUsers()).toBe(1);
    expect(await countSessions()).toBe(1);
  });

  it('allows a loopback client to bootstrap without a secret', async () => {
    await issueSetupSecret();

    expect((await bootstrap({ loopback: true })).ok).toBe(true);
    expect(await countUsers()).toBe(1);
  });

  it('creates nothing for a non-loopback client with no secret', async () => {
    await issueSetupSecret();

    const outcome = await bootstrap({ loopback: false });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.failure.kind).toBe('setup_authority_required');
    expect(await countUsers()).toBe(0);
    expect(await countSessions()).toBe(0);
  });

  it('creates nothing for a wrong secret, even from loopback', async () => {
    await issueSetupSecret();

    const outcome = await bootstrap({ setupSecret: 'not-the-issued-secret', loopback: true });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.failure.kind).toBe('setup_authority_invalid');
    expect(await countUsers()).toBe(0);
    expect(await countSessions()).toBe(0);
  });

  it('consumes the secret, so the same value cannot be presented twice', async () => {
    const secret = await issueSetupSecret();
    await bootstrap({ setupSecret: secret });

    const stored = await withSuperuser(database.superuserUrl, async (client) =>
      client.query('SELECT 1 FROM public.setup_secrets'),
    );

    expect(stored.rowCount).toBe(0);
    await expect(stat(setupSecretPath)).rejects.toThrow();
  });

  it('closes the route permanently once an owner exists', async () => {
    await bootstrap({ setupSecret: await issueSetupSecret() });

    // A closed route answers the same way whatever is presented to it, so a caller
    // learns nothing about the setup authority from probing it.
    for (const attempt of [
      await bootstrap({ loopback: true, username: 'second' }),
      await bootstrap({ setupSecret: 'a-value-that-was-never-issued', username: 'third' }),
    ]) {
      expect(attempt.ok).toBe(false);
      if (attempt.ok) continue;
      expect(attempt.failure.kind).toBe('bootstrap_closed');
    }
    expect(await countUsers()).toBe(1);
  });

  it('commits one owner when two requests race, and refuses the other', async () => {
    await issueSetupSecret();

    const outcomes = await Promise.all([
      bootstrap({ loopback: true, username: 'racer-one' }),
      bootstrap({ loopback: true, username: 'racer-two' }),
    ]);

    expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(1);
    const refused = outcomes.find((outcome) => !outcome.ok);
    expect(refused === undefined ? undefined : refused.ok ? undefined : refused.failure.kind).toBe(
      'bootstrap_closed',
    );
    expect(await countUsers()).toBe(1);
    expect(await countSessions()).toBe(1);
  });

  it('stores the password only as an Argon2id digest', async () => {
    await bootstrap({ loopback: true });

    const stored = await withSuperuser(database.superuserUrl, async (client) =>
      client.query<{ password_hash: string }>('SELECT password_hash FROM public.users'),
    );

    const digest = stored.rows[0]?.password_hash ?? '';
    expect(digest.startsWith('$argon2id$')).toBe(true);
    expect(digest.includes(PASSWORD)).toBe(false);
  });

  it.each([
    ['', 'username'],
    ['ab', 'username'],
    ['Uppercase', 'username'],
    ['has space', 'username'],
    ['a'.repeat(65), 'username'],
  ])('refuses the username %s without creating anything', async (username, field) => {
    const outcome = await bootstrap({ loopback: true, username });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.failure.kind).toBe('validation_failed');
    if (outcome.failure.kind !== 'validation_failed') return;
    expect(outcome.failure.issues.map((issue) => issue.field)).toEqual([field]);
    expect(await countUsers()).toBe(0);
  });

  it('refuses a password shorter than the minimum without creating anything', async () => {
    const outcome = await bootstrap({ loopback: true, password: 'short' });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.failure.kind).toBe('validation_failed');
    if (outcome.failure.kind !== 'validation_failed') return;
    expect(outcome.failure.issues.map((issue) => issue.field)).toEqual(['password']);
    expect(await countUsers()).toBe(0);
  });

  it('reports an invalid username and password together', async () => {
    const outcome = await bootstrap({ loopback: true, username: 'A', password: 'x' });

    expect(outcome.ok).toBe(false);
    if (outcome.ok || outcome.failure.kind !== 'validation_failed') return;
    expect(outcome.failure.issues.map((issue) => issue.field)).toEqual(['username', 'password']);
  });
});

it('local console creates exactly the chosen space and safely reuses repeated setup', async () => {
  const owner = await service.bootstrapOwner({
    username: USERNAME,
    password: PASSWORD,
    loopback: true,
  });
  if (!owner.ok) throw new Error('owner fixture failed');
  const local = createLocalAgentService(runtime.db, randomBytes(32));
  await expect(local.setup([])).rejects.toThrow('local_space_choices_required');
  const args = [
    '--name',
    'Synthetic local space',
    '--currency',
    'EUR',
    '--timezone',
    'UTC',
    '--locale',
    'en',
  ];
  const first = await local.setup(args);
  expect(first.created).toBe(true);
  expect(await local.setup(args)).toEqual({ ...first, created: false });
  expect(await local.setup([])).toEqual({ ...first, created: false });
});
