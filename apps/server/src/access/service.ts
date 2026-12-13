// tenancy-family: foundation
import { sql, type Kysely } from 'kysely';

import type { DatabaseSchema } from '../database.js';
import { credentialIssues, type ValidationIssue } from './credentials.js';
import { hashPassword, verifyPassword } from './passwords.js';
import {
  authenticateSession,
  issueSession,
  rebindCsrfToken,
  revokeSession,
  type AuthenticatedSession,
  type IssuedCredentials,
} from './sessions.js';
import { consumeSetupSecret, discardSetupAuthority } from './setup-authority.js';
import {
  clearLoginFailures,
  lockedSeconds,
  loginSubjects,
  recordLoginFailure,
} from './throttle.js';
import { generateToken } from './tokens.js';

/**
 * The Spaces & Access application service. It is the only writer of `users`,
 * `sessions`, `setup_secrets`, and `login_throttle`.
 */

export interface PublicUser {
  readonly id: string;
  readonly username: string;
}

export interface BootstrapCommand {
  readonly username: string;
  readonly password: string;
  readonly setupSecret?: string | undefined;
  /** Whether the request reached the process from a loopback address. */
  readonly loopback: boolean;
}

export type BootstrapFailure =
  | { readonly kind: 'validation_failed'; readonly issues: readonly ValidationIssue[] }
  | { readonly kind: 'setup_authority_required' }
  | { readonly kind: 'setup_authority_invalid' }
  | { readonly kind: 'bootstrap_closed' };

export type BootstrapOutcome =
  | { readonly ok: true; readonly user: PublicUser; readonly credentials: IssuedCredentials }
  | { readonly ok: false; readonly failure: BootstrapFailure };

export interface LoginCommand {
  readonly username: string;
  readonly password: string;
  readonly clientAddress: string;
  /** The session the caller arrived with, if any. It is replaced, never reused. */
  readonly replacesSessionId?: string | undefined;
}

export type LoginFailure =
  | { readonly kind: 'authentication_failed' }
  | { readonly kind: 'rate_limited'; readonly retryAfterSeconds: number };

export type LoginOutcome =
  | { readonly ok: true; readonly user: PublicUser; readonly credentials: IssuedCredentials }
  | { readonly ok: false; readonly failure: LoginFailure };

export interface ReauthenticateCommand {
  readonly sessionId: string;
  readonly userId: string;
  readonly password: string;
  readonly clientAddress: string;
}

export type ReauthenticateOutcome =
  { readonly ok: true } | { readonly ok: false; readonly failure: LoginFailure };

export interface AccessService {
  bootstrapOwner(command: BootstrapCommand): Promise<BootstrapOutcome>;
  logIn(command: LoginCommand): Promise<LoginOutcome>;
  logOut(sessionId: string): Promise<void>;
  authenticate(sessionToken: string): Promise<AuthenticatedSession | undefined>;
  reauthenticate(command: ReauthenticateCommand): Promise<ReauthenticateOutcome>;
  /** True while the instance still has no owner, which is also while bootstrap is open. */
  isSetupRequired(): Promise<boolean>;
  describeUser(userId: string): Promise<PublicUser | undefined>;
  /** Binds a fresh CSRF token to an existing session and returns it. */
  rotateCsrfToken(sessionId: string): Promise<string>;
}

/**
 * A digest of a value nobody knows, verified against when the account does not exist.
 * Without it an unknown account would answer sooner than a wrong password and the
 * difference would enumerate accounts.
 */
let absentAccountDigest: Promise<string> | undefined;
function digestForAbsentAccount(): Promise<string> {
  absentAccountDigest ??= hashPassword(generateToken());
  return absentAccountDigest;
}

export interface AccessServiceOptions {
  readonly db: Kysely<DatabaseSchema>;
  readonly setupSecretPath: string;
}

/** The unique index that admits one owner, named so the violation can be told apart. */
const SINGLE_OWNER_INDEX = 'users_single_owner_key';

/** Console-only local demo bootstrap; never used by the HTTP bootstrap route. */
export async function bootstrapLocalOwner({
  db,
  setupSecretPath,
}: AccessServiceOptions): Promise<boolean> {
  const existing = await db
    .selectFrom('users')
    .select('id')
    .where('is_owner', '=', true)
    .executeTakeFirst();
  if (existing !== undefined) return false;
  const passwordHash = await hashPassword('admin');
  const created = await db.transaction().execute(async (trx) => {
    const owner = await trx
      .insertInto('users')
      .values({ username: 'admin', password_hash: passwordHash, is_owner: true })
      .onConflict((conflict) => conflict.doNothing())
      .returning('id')
      .executeTakeFirst();
    if (owner === undefined) return false;
    await trx.deleteFrom('setup_secrets').execute();
    return true;
  });
  if (created) await discardSetupAuthority(db, setupSecretPath);
  return created;
}

function violatedConstraint(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const candidate = error as { code?: unknown; constraint?: unknown };
  if (candidate.code !== '23505') {
    return undefined;
  }
  return typeof candidate.constraint === 'string' ? candidate.constraint : '';
}

class BootstrapRefused extends Error {
  readonly failure: BootstrapFailure;

  constructor(failure: BootstrapFailure) {
    super(`bootstrap refused: ${failure.kind}`);
    this.name = 'BootstrapRefused';
    this.failure = failure;
  }
}

export function createAccessService({ db, setupSecretPath }: AccessServiceOptions): AccessService {
  async function ownerExists(): Promise<boolean> {
    const owner = await db
      .selectFrom('users')
      .select('id')
      .where('is_owner', '=', true)
      .executeTakeFirst();
    return owner !== undefined;
  }

  return {
    async bootstrapOwner(command) {
      const issues = credentialIssues(command.username, command.password);
      if (issues.length > 0) {
        return { ok: false, failure: { kind: 'validation_failed', issues } };
      }

      // A closed route answers the same way whatever authority is presented, so
      // probing it discloses nothing about the setup secret. The unique index below
      // remains the actual guarantee; this only avoids the work.
      if (await ownerExists()) {
        return { ok: false, failure: { kind: 'bootstrap_closed' } };
      }

      // Hashing is deliberately outside the transaction: it is the slowest step, and
      // holding a row lock through it would turn two racing requests into a long wait.
      const passwordHash = await hashPassword(command.password);

      try {
        const created = await db.transaction().execute(async (trx) => {
          if (command.setupSecret !== undefined) {
            if (!(await consumeSetupSecret(trx, command.setupSecret))) {
              throw new BootstrapRefused({ kind: 'setup_authority_invalid' });
            }
          } else if (!command.loopback) {
            throw new BootstrapRefused({ kind: 'setup_authority_required' });
          }

          const user = await trx
            .insertInto('users')
            .values({ username: command.username, password_hash: passwordHash, is_owner: true })
            .returning(['id', 'username'])
            .executeTakeFirstOrThrow();

          // Bootstrap is closing, so any authority still outstanding stops being one.
          await trx.deleteFrom('setup_secrets').execute();

          return { user, credentials: await issueSession(trx, user.id) };
        });

        // The row is gone; the operator-facing file goes with it.
        await discardSetupAuthority(db, setupSecretPath);
        return { ok: true, user: created.user, credentials: created.credentials };
      } catch (error) {
        if (error instanceof BootstrapRefused) {
          return { ok: false, failure: error.failure };
        }
        if (violatedConstraint(error) === SINGLE_OWNER_INDEX) {
          // The loser of a race. The winner's owner is committed; nothing of this
          // attempt survived the rollback.
          return { ok: false, failure: { kind: 'bootstrap_closed' } };
        }
        throw error;
      }
    },

    async logIn(command) {
      // The stored identifier is lower case, so the same value always maps to the same
      // account and to the same throttle bucket however the caller typed it.
      const username = command.username.trim().toLowerCase();
      const subjects = loginSubjects(username, command.clientAddress);

      const waiting = await lockedSeconds(db, subjects);
      if (waiting > 0) {
        return { ok: false, failure: { kind: 'rate_limited', retryAfterSeconds: waiting } };
      }

      const user = await db
        .selectFrom('users')
        .select(['id', 'username', 'password_hash'])
        .where('username', '=', username)
        .executeTakeFirst();

      const digest = user?.password_hash ?? (await digestForAbsentAccount());
      const correct = await verifyPassword(digest, command.password);
      if (user === undefined || !correct) {
        const earned = await recordLoginFailure(db, subjects);
        return earned > 0
          ? { ok: false, failure: { kind: 'rate_limited', retryAfterSeconds: earned } }
          : { ok: false, failure: { kind: 'authentication_failed' } };
      }

      await clearLoginFailures(db, subjects);
      if (command.replacesSessionId !== undefined) {
        await revokeSession(db, command.replacesSessionId);
      }
      return {
        ok: true,
        user: { id: user.id, username: user.username },
        credentials: await issueSession(db, user.id),
      };
    },

    async logOut(sessionId) {
      await revokeSession(db, sessionId);
    },

    async authenticate(sessionToken) {
      return authenticateSession(db, sessionToken);
    },

    async reauthenticate(command) {
      const user = await db
        .selectFrom('users')
        .select(['username', 'password_hash'])
        .where('id', '=', command.userId)
        .where('deleted_at', 'is', null)
        .executeTakeFirst();
      const subjects = loginSubjects(user?.username ?? '', command.clientAddress);
      const waiting = await lockedSeconds(db, subjects);
      if (waiting > 0) {
        return { ok: false, failure: { kind: 'rate_limited', retryAfterSeconds: waiting } };
      }

      const correct = await verifyPassword(
        user?.password_hash ?? (await digestForAbsentAccount()),
        command.password,
      );
      if (user === undefined || !correct) {
        const earned = await recordLoginFailure(db, subjects);
        return earned > 0
          ? { ok: false, failure: { kind: 'rate_limited', retryAfterSeconds: earned } }
          : { ok: false, failure: { kind: 'authentication_failed' } };
      }

      const refreshed = await db
        .updateTable('sessions')
        .set({ recent_password_authenticated_at: sql<Date>`now()` })
        .where('id', '=', command.sessionId)
        .where('user_id', '=', command.userId)
        .where('revoked_at', 'is', null)
        .where('absolute_expires_at', '>', sql<Date>`now()`)
        .executeTakeFirst();
      if (BigInt(refreshed.numUpdatedRows) !== 1n) {
        return { ok: false, failure: { kind: 'authentication_failed' } };
      }
      await clearLoginFailures(db, subjects);
      return { ok: true };
    },

    async isSetupRequired() {
      return !(await ownerExists());
    },

    async describeUser(userId) {
      return db
        .selectFrom('users')
        .select(['id', 'username'])
        .where('id', '=', userId)
        .where('deleted_at', 'is', null)
        .executeTakeFirst();
    },

    async rotateCsrfToken(sessionId) {
      return rebindCsrfToken(db, sessionId);
    },
  };
}
