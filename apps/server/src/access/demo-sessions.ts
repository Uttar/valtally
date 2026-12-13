// tenancy-family: foundation
import { createHmac } from 'node:crypto';
import { sql, type Kysely } from 'kysely';

import type { DatabaseSchema } from '../database.js';
import { withTenantContext } from '../tenancy.js';
import type { LoginOutcome } from './service.js';
import { authenticateSession, issueSession, type AuthenticatedSession } from './sessions.js';
import { generateToken, hashToken, tokensMatch } from './tokens.js';

const demoIssuer = 'urn:valtally:public-demo:v1';
export const DEMO_SESSION_SECONDS = 60 * 60;
const maxSessionsPerDemo = 128;
const maxSessionsPerClient = 8;
const demoName = /^demo[1-9][0-9]?$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export interface DemoAccount {
  readonly username: string;
  readonly subject: string;
  readonly actorId: string;
  readonly spaceId: string;
}

export function parseDemoAccounts(value: string): readonly DemoAccount[] {
  if (Buffer.byteLength(value) > 4096) throw new Error('invalid_demo_accounts');
  const entries: unknown = JSON.parse(value);
  if (!Array.isArray(entries) || entries.length > 20) throw new Error('invalid_demo_accounts');
  const accounts: DemoAccount[] = [];
  for (const entry of entries as unknown[]) {
    if (!entry || typeof entry !== 'object' || Object.keys(entry).length !== 4)
      throw new Error('invalid_demo_accounts');
    const { username, subject, actorId, spaceId } = entry as Partial<DemoAccount>;
    if (
      typeof username !== 'string' ||
      !demoName.test(username) ||
      typeof subject !== 'string' ||
      !uuid.test(subject) ||
      typeof actorId !== 'string' ||
      !uuid.test(actorId) ||
      typeof spaceId !== 'string' ||
      !uuid.test(spaceId) ||
      accounts.some(
        (a) =>
          a.username === username ||
          a.subject === subject ||
          a.actorId === actorId ||
          a.spaceId === spaceId,
      )
    )
      throw new Error('invalid_demo_accounts');
    accounts.push({ username, subject, actorId, spaceId });
  }
  return accounts;
}

export interface DemoSession {
  readonly session: AuthenticatedSession;
  readonly username: string;
  readonly spaceId: string;
}

export interface DemoSessions {
  logIn(input: {
    readonly username: string;
    readonly password: string;
    readonly clientAddress: string;
  }): Promise<LoginOutcome>;
  authenticate(cookie: string): Promise<DemoSession | undefined>;
}

/** Demo cookies are unusable as ordinary session tokens, even on earlier releases. */
export function createDemoSessions(options: {
  readonly accounts: readonly DemoAccount[];
  readonly db: Kysely<DatabaseSchema>;
  readonly identityIssuer: string;
  readonly masterKey: Uint8Array;
  readonly passwordDigest: string;
}): DemoSessions {
  const { db, identityIssuer, masterKey, passwordDigest } = options;
  const accounts = new Map(options.accounts.map((a) => [a.username, a]));

  function credential(account: DemoAccount, nonce: string) {
    return createHmac('sha256', masterKey)
      .update(
        JSON.stringify([
          demoIssuer,
          identityIssuer,
          account.username,
          account.subject,
          account.actorId,
          account.spaceId,
          passwordDigest,
          nonce,
        ]),
      )
      .digest('base64url');
  }

  async function eligible(account: DemoAccount): Promise<boolean> {
    return withTenantContext(
      db,
      { actorId: account.actorId, financialSpaceId: account.spaceId },
      async (trx) => {
        const row = await trx
          .selectFrom('financial_space_members as m')
          .innerJoin('users as u', 'u.id', 'm.user_id')
          .innerJoin('financial_spaces as s', 's.id', 'm.financial_space_id')
          .select('s.name')
          .where('m.user_id', '=', account.actorId)
          .where('m.financial_space_id', '=', account.spaceId)
          .where('m.role', '=', 'owner')
          .where('m.departed_at', 'is', null)
          .where('s.archived_at', 'is', null)
          .where('u.identity_issuer', '=', identityIssuer)
          .where('u.identity_subject', '=', account.subject)
          .where('u.is_owner', '=', false)
          .where('u.password_hash', 'is', null)
          .where('u.deleted_at', 'is', null)
          .executeTakeFirst();
        return row?.name.startsWith(account.username + ' · ') === true;
      },
    );
  }

  // A shared password protects demo access. Limit attempts per client and
  // cap the accounting map so admission cannot exhaust application memory.
  const windowMilliseconds = 60_000;
  let windowEnds = 0;
  const attempts = new Map<string, number>();
  function admit(address: string): number {
    const now = Date.now();
    if (now >= windowEnds) {
      attempts.clear();
      windowEnds = now + windowMilliseconds;
    }
    const count = attempts.get(address);
    if ((count ?? 0) >= 20 || (count === undefined && attempts.size >= 2048))
      return Math.max(1, Math.ceil((windowEnds - now) / 1000));
    attempts.set(address, (count ?? 0) + 1);
    return 0;
  }

  const refused = { ok: false, failure: { kind: 'authentication_failed' } } as const;
  return {
    async logIn(input) {
      const retryAfterSeconds = admit(input.clientAddress);
      if (retryAfterSeconds)
        return { ok: false, failure: { kind: 'rate_limited', retryAfterSeconds } };
      const account = accounts.get(input.username);
      if (
        !tokensMatch(hashToken(input.password), passwordDigest) ||
        !account ||
        !(await eligible(account))
      )
        return refused;
      const client = createHmac('sha256', masterKey)
        .update(JSON.stringify([demoIssuer, 'client', input.clientAddress]))
        .digest('hex');
      return db.transaction().execute(async (trx) => {
        // Serialize admission across replicas and bound the retained rows per alias.
        await sql`select pg_advisory_xact_lock(hashtextextended(${demoIssuer + account.actorId}, 0))`.execute(
          trx,
        );
        const demoRows = trx
          .selectFrom('sessions')
          .select('identity_session_id')
          .where('user_id', '=', account.actorId)
          .where('identity_issuer', '=', demoIssuer);
        await trx
          .deleteFrom('sessions')
          .where('user_id', '=', account.actorId)
          .where('identity_issuer', '=', demoIssuer)
          .where((eb) =>
            eb.or([
              eb('revoked_at', 'is not', null),
              eb('absolute_expires_at', '<=', sql<Date>`now()`),
            ]),
          )
          .execute();
        const existing = await demoRows.limit(maxSessionsPerDemo).execute();
        if (
          existing.length >= maxSessionsPerDemo ||
          existing.filter((row) => row.identity_session_id?.startsWith(client + '.')).length >=
            maxSessionsPerClient
        )
          return { ok: false, failure: { kind: 'rate_limited', retryAfterSeconds: 60 } };
        const nonce = generateToken();
        const credentials = await issueSession(
          trx,
          account.actorId,
          {
            issuer: demoIssuer,
            subject: account.actorId,
            providerSessionId: client + '.' + generateToken(),
            authenticatedAt: Math.floor(Date.now() / 1000),
          },
          { token: credential(account, nonce), absoluteSeconds: DEMO_SESSION_SECONDS },
        );
        return {
          ok: true,
          user: { id: account.actorId, username: account.username },
          credentials: { ...credentials, sessionToken: account.username + '.' + nonce },
        };
      });
    },

    async authenticate(cookie) {
      const match = /^(demo[1-9][0-9]?)\.([A-Za-z0-9_-]{43})$/.exec(cookie);
      const account = match && accounts.get(match[1]!);
      if (!match || !account) return undefined;
      const session = await authenticateSession(db, credential(account, match[2]!));
      if (
        session?.identityIssuer !== demoIssuer ||
        session.userId !== account.actorId ||
        !(await eligible(account))
      )
        return undefined;
      return { session, username: account.username, spaceId: account.spaceId };
    },
  };
}
