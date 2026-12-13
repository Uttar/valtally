import { createLocalAgentService } from '../../src/access/local-agent.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  createPersonalAccessTokensService,
  issueLocalAgentToken,
  revokeLocalAgentTokens,
  type PersonalAccessTokensService,
} from '../../src/access/personal-access-tokens.js';
import { createAccessService, type AccessService } from '../../src/access/service.js';
import { createAssetsService } from '../../src/assets/service.js';
import { createAuditWriter } from '../../src/audit/service.js';
import {
  createMigrationDatabase,
  createRuntimeDatabase,
  type Database,
} from '../../src/database.js';
import { LIMITS } from '../../src/limits.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { createSpacesService, type SpacesService } from '../../src/access/spaces.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import { createTestDatabase, withSuperuser, type TestDatabase } from './helpers/postgres.js';

const discardDatabaseErrors = { error() {} };
const PASSWORD = 'synthetic-owner-passphrase';
let database: TestDatabase;
let runtime: Database;
let access: AccessService;
let pats: PersonalAccessTokensService;
let spaces: SpacesService;
let workspace: string;
let actorId: string;
let sessionId: string;
let spaceId: string;
let masterKey: Buffer;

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
  runtime = createRuntimeDatabase(database.runtimeUrl, discardDatabaseErrors);
  workspace = await mkdtemp(join(tmpdir(), 'valtally-pat-'));
  access = createAccessService({
    db: runtime.db,
    setupSecretPath: join(workspace, 'setup-secret'),
  });
  spaces = createSpacesService({ db: runtime.db, assets: createAssetsService() });
  masterKey = randomBytes(32);
  pats = createPersonalAccessTokensService({
    db: runtime.db,
    masterKey,
    audit: createAuditWriter(),
  });
  const owner = await access.bootstrapOwner({
    username: 'owner',
    password: PASSWORD,
    loopback: true,
  });
  if (!owner.ok) throw new Error('owner fixture failed');
  actorId = owner.user.id;
  const session = await access.authenticate(owner.credentials.sessionToken);
  if (session === undefined) throw new Error('session fixture failed');
  sessionId = session.sessionId;
  const created = await spaces.create({
    userId: actorId,
    name: 'Synthetic space',
    timezone: 'UTC',
    defaultLocale: 'en',
    baseAssetCode: 'RUB',
  });
  if (!created.ok) throw new Error('space fixture failed');
  spaceId = created.space.id;
});

afterEach(async () => {
  await runtime.close();
  await rm(workspace, { recursive: true, force: true });
  await database.drop();
});

function issue(overrides: Partial<Parameters<PersonalAccessTokensService['issue']>[0]> = {}) {
  return pats.issue({
    actorId,
    sessionId,
    financialSpaceId: spaceId,
    correlationId: randomUUID(),
    ...overrides,
  });
}

type IssueOutcome = Awaited<ReturnType<PersonalAccessTokensService['issue']>>;
type IssueFailureProjection =
  | { readonly kind: 'not_found' | 'authentication_required' }
  | {
      readonly kind: 'validation_failed';
      readonly fields: readonly ('scopes' | 'expires_at')[];
    };

function issueFailure(outcome: IssueOutcome): IssueFailureProjection | undefined {
  if (outcome.ok) return undefined;
  return outcome.failure.kind === 'validation_failed'
    ? { kind: outcome.failure.kind, fields: [...outcome.failure.fields] }
    : { kind: outcome.failure.kind };
}

function list(page: { readonly cursor?: string | undefined; readonly limit: number }) {
  return pats.list({ actorId, financialSpaceId: spaceId, ...page });
}

async function waitForBlocked(count: number) {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const blocked = await withSuperuser(database.superuserUrl, (client) =>
      client.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
      ),
    );
    if ((blocked.rows[0]?.count ?? 0) >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('PAT lock deadline');
}

describe('PAT lifecycle under the runtime role', () => {
  it('returns the credential once and persists only its keyed digest and metadata', async () => {
    const outcome = await issue();
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;

    const listed = await list({ limit: LIMITS.list.maximumPageSize });
    expect(listed).toEqual({ ok: true, tokens: [outcome.token.metadata], nextCursor: null });
    expect(JSON.stringify(listed).includes(outcome.token.credential)).toBe(false);

    const stored = await withSuperuser(database.superuserUrl, (client) =>
      client.query<{ token_digest: Buffer; public_prefix: string }>(
        'SELECT token_digest, public_prefix FROM public.personal_access_tokens WHERE id = $1',
        [outcome.token.metadata.id],
      ),
    );
    expect(stored.rows[0]?.token_digest.length).toBe(32);
    expect(stored.rows[0]?.token_digest.includes(Buffer.from(outcome.token.credential))).toBe(
      false,
    );
    expect(
      outcome.token.credential.includes(stored.rows[0]?.token_digest.toString('hex') ?? ''),
    ).toBe(false);
  });

  it('uses the exact default read scopes and accepts a future expiry', async () => {
    const expiresAt = new Date(Date.now() + 60_000);
    const outcome = await issue({ expiresAt });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.token.metadata.scopes).toEqual([
      'space:read',
      'accounts:read',
      'transactions:read',
      'configuration:read',
      'imports:read',
    ]);
    expect(outcome.token.metadata.expiresAt).toEqual(expiresAt);
  });

  it('rejects an empty explicit scope set and a non-future expiry deterministically', async () => {
    const emptyScopes = await issue({ scopes: [] });
    expect(emptyScopes.ok, 'empty PAT scopes unexpectedly issued a credential').toBe(false);
    expect(issueFailure(emptyScopes)).toEqual({
      kind: 'validation_failed',
      fields: ['scopes'],
    });
    const pastExpiry = await issue({ expiresAt: new Date('2000-01-01T00:00:00Z') });
    expect(pastExpiry.ok, 'past PAT expiry unexpectedly issued a credential').toBe(false);
    expect(issueFailure(pastExpiry)).toEqual({
      kind: 'validation_failed',
      fields: ['expires_at'],
    });
  });

  it.each([null, new Date('2000-01-01T00:00:00Z')])(
    'issues and revokes when recent password state is missing or stale',
    async (recent) => {
      await withSuperuser(database.superuserUrl, (client) =>
        client.query(
          'UPDATE public.sessions SET recent_password_authenticated_at = $1 WHERE id = $2',
          [recent, sessionId],
        ),
      );
      const outcome = await issue();
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) throw new Error('issue failed');
      expect(
        await pats.revoke({
          actorId,
          sessionId,
          financialSpaceId: spaceId,
          tokenId: outcome.token.metadata.id,
          correlationId: randomUUID(),
        }),
      ).toEqual({ ok: true });
    },
  );

  it.each([
    'revoked_at = now()',
    "absolute_expires_at = now() - interval '1 second'",
    "last_seen_at = now() - interval '25 hours'",
  ])('rejects token management with an invalid session: %s', async (assignment) => {
    const issued = await issue();
    if (!issued.ok) throw new Error('issue failed');
    await withSuperuser(database.superuserUrl, (client) =>
      client.query(`UPDATE sessions SET ${assignment} WHERE id = $1`, [sessionId]),
    );
    expect(issueFailure(await issue())).toEqual({ kind: 'authentication_required' });
    expect(
      await pats.revoke({
        actorId,
        sessionId,
        financialSpaceId: spaceId,
        tokenId: issued.token.metadata.id,
        correlationId: randomUUID(),
      }),
    ).toEqual({ ok: false, failure: { kind: 'authentication_required' } });
  });

  it('commits issue and revoke audit references with bounded metadata', async () => {
    const issued = await issue();
    if (!issued.ok) throw new Error('issue failed');
    const revoked = await pats.revoke({
      actorId,
      sessionId,
      financialSpaceId: spaceId,
      tokenId: issued.token.metadata.id,
      correlationId: randomUUID(),
    });
    expect(revoked).toEqual({ ok: true });

    const audit = await withSuperuser(database.superuserUrl, (client) =>
      client.query<{ action: string; safe_metadata: unknown }>(
        "SELECT action, safe_metadata FROM public.audit_events WHERE action IN ('personal_access_token.issued', 'personal_access_token.revoked') ORDER BY occurred_at",
      ),
    );
    expect(audit.rows).toEqual([
      { action: 'personal_access_token.issued', safe_metadata: { version: 1 } },
      { action: 'personal_access_token.revoked', safe_metadata: { version: 1 } },
    ]);
  });

  it('rolls back token creation when its audit reference cannot commit', async () => {
    const failing = createPersonalAccessTokensService({
      db: runtime.db,
      masterKey: randomBytes(32),
      audit: { append: async () => Promise.reject(new Error('synthetic audit refusal')) },
    });
    let auditRefused = false;
    try {
      await failing.issue({
        actorId,
        sessionId,
        financialSpaceId: spaceId,
        correlationId: randomUUID(),
      });
    } catch (error) {
      auditRefused = error instanceof Error && error.message === 'synthetic audit refusal';
    }
    expect(auditRefused, 'PAT issue audit refusal did not reject safely').toBe(true);
    const count = await withSuperuser(database.superuserUrl, (client) =>
      client.query<{ count: string }>('SELECT count(*)::text AS count FROM personal_access_tokens'),
    );
    expect(count.rows[0]?.count).toBe('0');
  });

  it('rolls back token revocation when its audit reference cannot commit', async () => {
    const issued = await issue();
    if (!issued.ok) throw new Error('issue failed');
    const failing = createPersonalAccessTokensService({
      db: runtime.db,
      masterKey: randomBytes(32),
      audit: { append: async () => Promise.reject(new Error('synthetic audit refusal')) },
    });
    await expect(
      failing.revoke({
        actorId,
        sessionId,
        financialSpaceId: spaceId,
        tokenId: issued.token.metadata.id,
        correlationId: randomUUID(),
      }),
    ).rejects.toThrow('synthetic audit refusal');
    const stored = await withSuperuser(database.superuserUrl, (client) =>
      client.query<{ revoked: boolean }>(
        'SELECT revoked_at IS NOT NULL AS revoked FROM personal_access_tokens WHERE id = $1',
        [issued.token.metadata.id],
      ),
    );
    expect(stored.rows[0]).toEqual({ revoked: false });
  });

  it('returns not found for absent and already-revoked identifiers', async () => {
    const absent = {
      actorId,
      sessionId,
      financialSpaceId: spaceId,
      tokenId: randomUUID(),
      correlationId: randomUUID(),
    };
    expect(await pats.revoke(absent)).toEqual({ ok: false, failure: { kind: 'not_found' } });
    const issued = await issue();
    if (!issued.ok) throw new Error('issue failed');
    const command = { ...absent, tokenId: issued.token.metadata.id };
    expect(await pats.revoke(command)).toEqual({ ok: true });
    expect(await pats.revoke(command)).toEqual({ ok: false, failure: { kind: 'not_found' } });
  });

  it('pages in stable UUID order with replayable non-overlapping cursors', async () => {
    await issue();
    await issue();
    await issue();

    const complete = await list({ limit: LIMITS.list.maximumPageSize });
    const first = await list({ limit: 1 });
    expect(complete.ok).toBe(true);
    expect(first.ok).toBe(true);
    if (!complete.ok || !first.ok) return;
    expect(complete.tokens.map((token) => token.id)).toEqual(
      complete.tokens.map((token) => token.id).toSorted(),
    );
    expect(first.tokens).toHaveLength(1);
    expect(first.nextCursor).toBe(first.tokens[0]?.id);
    if (first.nextCursor === null) return;

    const second = await list({ cursor: first.nextCursor, limit: 1 });
    const replay = await list({ cursor: first.nextCursor, limit: 1 });
    expect(second).toEqual(replay);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.tokens).toHaveLength(1);
    expect(second.tokens[0]?.id).not.toBe(first.tokens[0]?.id);
  });

  it('returns at most the repository maximum and exposes a continuation cursor', async () => {
    for (let index = 0; index <= LIMITS.list.maximumPageSize; index += 1) {
      const outcome = await issue();
      expect(outcome.ok).toBe(true);
    }

    const page = await list({ limit: LIMITS.list.maximumPageSize });
    expect(page.ok).toBe(true);
    if (!page.ok) return;
    expect(page.tokens).toHaveLength(LIMITS.list.maximumPageSize);
    expect(page.nextCursor).toBe(page.tokens.at(-1)?.id);
  });
});

describe('PAT authorization under tenant context', () => {
  it.each(['owner', 'local'] as const)(
    'overlaps callbacks while %s revocation waits for every active use',
    async (kind) => {
      const issued =
        kind === 'local'
          ? await issueLocalAgentToken(
              { db: runtime.db, masterKey, audit: createAuditWriter() },
              {
                actorId,
                financialSpaceId: spaceId,
              },
            )
          : await issue();
      const token = 'credential' in issued ? issued : issued.ok ? issued.token : undefined;
      if (!token) throw new Error('issue failed');
      let arrivals = 0;
      let arrived!: () => void;
      const together = new Promise<void>((resolve) => {
        arrived = resolve;
      });
      const releases: (() => void)[] = [];
      const gates = [0, 1].map(
        () =>
          new Promise<void>((resolve) => {
            releases.push(resolve);
          }),
      );
      async function bounded<T>(promise: Promise<T>): Promise<T> {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          return await Promise.race([
            promise,
            new Promise<never>((_resolve, reject) => {
              timer = setTimeout(() => reject(new Error('PAT concurrency deadline')), 2000);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      }
      const command = {
        credential: token.credential,
        financialSpaceId: spaceId,
        requiredScopes: ['space:read'] as const,
      };
      const actions = gates.map((gate) =>
        pats.authorize(command, async () => {
          if (++arrivals === 2) arrived();
          await gate;
          return 'visible';
        }),
      );
      let revoke: Promise<unknown> | undefined;
      let laterUse: Promise<unknown> | undefined;
      let revoked = false;
      try {
        // A blocking metadata update would prevent the second callback from entering.
        await bounded(together);
        revoke = (
          kind === 'local'
            ? revokeLocalAgentTokens(runtime.db, createAuditWriter(), {
                actorId,
                financialSpaceId: spaceId,
              })
            : pats.revoke({
                actorId,
                sessionId,
                financialSpaceId: spaceId.toUpperCase(),
                tokenId: token.metadata.id,
                correlationId: randomUUID(),
              })
        ).then((value) => {
          revoked = true;
          return value;
        });
        await waitForBlocked(1);
        let laterCallback = false;
        laterUse = pats.authorize(command, () => {
          laterCallback = true;
          return Promise.resolve('forbidden');
        });
        await waitForBlocked(2);
        releases[0]?.();
        expect(await bounded(actions[0]!)).toEqual({ ok: true, value: 'visible' });
        expect(revoked).toBe(false);
        releases[1]?.();
        expect(await bounded(actions[1]!)).toEqual({ ok: true, value: 'visible' });
        await bounded(revoke);
        expect(await bounded(laterUse)).toEqual({
          ok: false,
          failure: { kind: 'invalid_credential' },
        });
        expect(laterCallback).toBe(false);
        expect(await pats.authorize(command, () => Promise.resolve('forbidden'))).toEqual({
          ok: false,
          failure: { kind: 'invalid_credential' },
        });
      } finally {
        releases.forEach((release) => release());
        await Promise.allSettled([
          ...actions,
          ...(revoke ? [revoke] : []),
          ...(laterUse ? [laterUse] : []),
        ]);
      }
    },
  );

  it('rejects expiry during an authorization lock wait before entering the callback', async () => {
    const issued = await issue();
    if (!issued.ok) throw new Error('issue failed');
    const lockKey = JSON.stringify([
      'personal_access_token',
      spaceId.toLowerCase(),
      issued.token.metadata.prefix,
    ]);
    let entered = false;
    let authorization: ReturnType<PersonalAccessTokensService['authorize']> | undefined;
    try {
      await withSuperuser(database.superuserUrl, async (client) => {
        await client.query('BEGIN');
        try {
          await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [lockKey]);
          authorization = pats.authorize(
            {
              credential: issued.token.credential,
              financialSpaceId: spaceId,
              requiredScopes: ['space:read'],
            },
            () => {
              entered = true;
              return Promise.resolve('must-not-run');
            },
          );
          await waitForBlocked(1);
          await client.query(
            "UPDATE personal_access_tokens SET created_at = clock_timestamp() - interval '1 minute', expires_at = clock_timestamp() - interval '1 microsecond' WHERE id = $1",
            [issued.token.metadata.id],
          );
        } finally {
          await client.query('COMMIT');
        }
      });
      expect(await authorization).toEqual({
        ok: false,
        failure: { kind: 'invalid_credential' },
      });
      expect(entered).toBe(false);
      const listed = await list({ limit: LIMITS.list.maximumPageSize });
      expect(listed.ok && listed.tokens[0]?.lastUsedAt).toBeNull();
    } finally {
      if (authorization) await Promise.allSettled([authorization]);
    }
  });

  it('rolls back the callback when expiry is changed before the final metadata update', async () => {
    const issued = await issue();
    if (!issued.ok) throw new Error('issue failed');
    const outcome = await pats.authorize(
      {
        credential: issued.token.credential,
        financialSpaceId: spaceId,
        requiredScopes: ['space:read'],
      },
      async (trx) => {
        await trx
          .updateTable('financial_spaces')
          .set({ name: 'Synthetic rollback marker' })
          .where('id', '=', spaceId)
          .execute();
        await withSuperuser(database.superuserUrl, (client) =>
          client.query(
            "UPDATE personal_access_tokens SET created_at = clock_timestamp() - interval '1 minute', expires_at = clock_timestamp() - interval '1 microsecond' WHERE id = $1",
            [issued.token.metadata.id],
          ),
        );
        return 'must-not-commit';
      },
    );
    expect(outcome).toEqual({ ok: false, failure: { kind: 'invalid_credential' } });
    const space = await withSuperuser(database.superuserUrl, (client) =>
      client.query<{ name: string }>('SELECT name FROM financial_spaces WHERE id = $1', [spaceId]),
    );
    expect(space.rows[0]?.name).toBe('Synthetic space');
    const listed = await list({ limit: LIMITS.list.maximumPageSize });
    expect(listed.ok && listed.tokens[0]?.lastUsedAt).toBeNull();
  });
  it('passes only the underlying owner and public PAT identifiers to the transaction callback', async () => {
    const issued = await issue({ scopes: ['accounts:read'] });
    if (!issued.ok) throw new Error('issue failed');

    const outcome = await pats.authorize(
      {
        credential: issued.token.credential,
        financialSpaceId: spaceId,
        requiredScopes: ['accounts:read'],
      },
      (_trx, principal) => Promise.resolve(principal),
    );

    expect(outcome).toMatchObject({
      ok: true,
      value: {
        ownerUserId: actorId,
        personalAccessTokenId: issued.token.metadata.id,
      },
    });
  });

  it('authorizes the bound space, advances last-used, and permits concurrent use', async () => {
    const issued = await issue({ scopes: ['space:read'] });
    if (!issued.ok) throw new Error('issue failed');

    const outcomes = await Promise.all(
      [0, 1].map(() =>
        pats.authorize(
          {
            credential: issued.token.credential,
            financialSpaceId: spaceId,
            requiredScopes: ['space:read'],
          },
          () => Promise.resolve('visible'),
        ),
      ),
    );
    expect(outcomes).toEqual([
      { ok: true, value: 'visible' },
      { ok: true, value: 'visible' },
    ]);
    const listed = await list({ limit: LIMITS.list.maximumPageSize });
    expect(listed.ok && listed.tokens[0]?.lastUsedAt).toBeInstanceOf(Date);
  });

  it.each(['malformed', 'vlt_pat_1.00000000-0000-4000-8000-000000000000.invalid.invalid'])(
    'rejects malformed or invalid credentials',
    async (credential) => {
      expect(
        await pats.authorize(
          { credential, financialSpaceId: spaceId, requiredScopes: ['space:read'] },
          () => Promise.resolve('not-run'),
        ),
      ).toEqual({ ok: false, failure: { kind: 'invalid_credential' } });
    },
  );

  it('refuses missing scope before invoking the resource read', async () => {
    const issued = await issue({ scopes: ['accounts:read'] });
    if (!issued.ok) throw new Error('issue failed');
    let invoked = false;
    expect(
      await pats.authorize(
        {
          credential: issued.token.credential,
          financialSpaceId: spaceId,
          requiredScopes: ['space:read'],
        },
        () => {
          invoked = true;
          return Promise.resolve('not-visible');
        },
      ),
    ).toEqual({ ok: false, failure: { kind: 'insufficient_scope' } });
    expect(invoked).toBe(false);
  });

  it('returns not found for a valid token aimed at a different well-formed space', async () => {
    const issued = await issue({ scopes: ['space:read'] });
    if (!issued.ok) throw new Error('issue failed');
    expect(
      await pats.authorize(
        {
          credential: issued.token.credential,
          financialSpaceId: randomUUID(),
          requiredScopes: ['space:read'],
        },
        () => Promise.resolve('not-run'),
      ),
    ).toEqual({ ok: false, failure: { kind: 'not_found' } });
  });

  it.each(['expired', 'revoked'])(
    'rejects an %s token without advancing last-used',
    async (state) => {
      const issued = await issue();
      if (!issued.ok) throw new Error('issue failed');
      await withSuperuser(database.superuserUrl, (client) =>
        client.query(
          state === 'expired'
            ? `UPDATE personal_access_tokens
                SET created_at = now() - interval '1 minute',
                    expires_at = now() - interval '1 second'
              WHERE id = $1`
            : 'UPDATE personal_access_tokens SET revoked_at = now(), updated_at = now() WHERE id = $1',
          [issued.token.metadata.id],
        ),
      );
      expect(
        await pats.authorize(
          {
            credential: issued.token.credential,
            financialSpaceId: spaceId,
            requiredScopes: ['space:read'],
          },
          () => Promise.resolve('not-run'),
        ),
      ).toEqual({ ok: false, failure: { kind: 'invalid_credential' } });
      const listed = await list({ limit: LIMITS.list.maximumPageSize });
      expect(listed.ok && listed.tokens[0]?.lastUsedAt).toBeNull();
    },
  );

  it('uses the normative recent-password window from the database clock', () => {
    expect(LIMITS.session.recentPasswordSeconds).toBe(15 * 60);
  });
});

describe('local console delegation under the runtime role', () => {
  it('reuses the space, never resets owner credentials, and revokes only local grants', async () => {
    const local = createLocalAgentService(runtime.db, masterKey);
    expect(await local.setup([])).toEqual({ ok: true, space_id: spaceId, created: false });
    await expect(
      local.setup([
        '--name',
        'Different',
        '--currency',
        'EUR',
        '--timezone',
        'UTC',
        '--locale',
        'en',
      ]),
    ).rejects.toThrow('local_space_choices_conflict');
    const manual = await issue();
    if (!manual.ok) throw new Error('manual token fixture failed');
    await access.logOut(sessionId);
    // Docker console authority works without a browser session; HTTP PAT issue still refuses.
    expect((await issue()).ok).toBe(false);
    const grant = await local.grant();
    const authorized = await pats.authorize(
      {
        credential: grant.credential,
        financialSpaceId: spaceId,
        requiredScopes: ['imports:commit', 'transactions:write'],
      },
      () => Promise.resolve(true),
    );
    expect(authorized).toEqual({ ok: true, value: true });
    const observed = await withSuperuser(database.superuserUrl, async (client) =>
      client.query<{
        source: string;
        authentication_mechanism: string;
        finite: boolean;
      }>(`SELECT a.source,a.authentication_mechanism,
      p.expires_at > now() AND p.expires_at <= now() + interval '8 hours' AS finite
      FROM audit_events a JOIN personal_access_tokens p ON p.financial_space_id=a.financial_space_id AND p.id=a.target_id
      WHERE a.authentication_mechanism='local_console' AND a.action='personal_access_token.issued'`),
    );
    expect(observed.rows).toEqual([
      { source: 'local_console', authentication_mechanism: 'local_console', finite: true },
    ]);
    await local.revoke();
    expect(
      (
        await pats.authorize(
          {
            credential: grant.credential,
            financialSpaceId: spaceId,
            requiredScopes: ['space:read'],
          },
          () => Promise.resolve(true),
        )
      ).ok,
    ).toBe(false);
    expect(
      (
        await pats.authorize(
          {
            credential: manual.token.credential,
            financialSpaceId: spaceId,
            requiredScopes: ['space:read'],
          },
          () => Promise.resolve(true),
        )
      ).ok,
    ).toBe(true);
    const login = await access.logIn({
      username: 'owner',
      password: PASSWORD,
      clientAddress: '127.0.0.1',
    });
    expect(login.ok).toBe(true);
  });
});

it('rolls local credential issuance back when its audit append fails', async () => {
  const before = await list({ limit: 100 });
  if (!before.ok) throw new Error('token-list fixture failed');
  await expect(
    issueLocalAgentToken(
      {
        db: runtime.db,
        masterKey,
        audit: {
          async append() {
            return Promise.reject(new Error('synthetic_audit_failure'));
          },
        },
      },
      { actorId, financialSpaceId: spaceId },
    ),
  ).rejects.toThrow('synthetic_audit_failure');
  const after = await list({ limit: 100 });
  if (!after.ok) throw new Error('token-list fixture failed');
  expect(after.tokens.length).toBe(before.tokens.length);
});
