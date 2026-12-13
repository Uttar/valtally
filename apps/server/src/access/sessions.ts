// tenancy-family: foundation
import type { VerifiedIdentity } from '../../identity-provider.js';
import { sql, type Kysely, type Transaction } from 'kysely';

import type { DatabaseSchema } from '../database.js';
import { LIMITS } from '../limits.js';
import { generateToken, hashToken } from './tokens.js';

/**
 * Session lifecycle.
 *
 * Every expiry decision is evaluated by the database, so one clock decides whether a
 * session is still alive and an application host with a skewed clock cannot extend or
 * shorten one.
 */

export interface IssuedCredentials {
  readonly sessionToken: string;
  readonly csrfToken: string;
}

/** Creates a session and returns the two bearer values, which are never stored. */
export async function issueSession(
  db: Kysely<DatabaseSchema> | Transaction<DatabaseSchema>,
  userId: string,
  identity?: VerifiedIdentity,
  options: { token?: string; absoluteSeconds?: number } = {},
): Promise<IssuedCredentials> {
  const sessionToken = options.token ?? generateToken();
  const absoluteSeconds = options.absoluteSeconds ?? LIMITS.session.absoluteSeconds;
  const csrfToken = generateToken();
  await db
    .insertInto('sessions')
    .values({
      user_id: userId,
      token_hash: hashToken(sessionToken),
      csrf_token_hash: hashToken(csrfToken),
      recent_password_authenticated_at: identity ? null : sql<Date>`now()`,
      ...(identity
        ? {
            identity_issuer: identity.issuer,
            verified_email: identity.verifiedEmail ?? null,
            identity_session_id: identity.providerSessionId,
            identity_authenticated_at: new Date(identity.authenticatedAt * 1000),
            recent_identity_authenticated_at: sql<Date | null>`CASE WHEN ${identity.confirmedAt !== undefined} AND
          to_timestamp(${identity.confirmedAt ?? 0}) > now() - make_interval(secs => ${LIMITS.session.recentPasswordSeconds})
          AND to_timestamp(${identity.confirmedAt ?? 0}) <= now() + interval '30 seconds'
          THEN to_timestamp(${identity.confirmedAt ?? 0}) ELSE NULL END`,
          }
        : {}),
      absolute_expires_at: identity
        ? sql<Date>`LEAST(to_timestamp(${identity.authenticatedAt}) + make_interval(secs => ${absoluteSeconds}), now() + make_interval(secs => ${absoluteSeconds}))`
        : sql<Date>`now() + make_interval(secs => ${absoluteSeconds})`,
    })
    .execute();
  return { sessionToken, csrfToken };
}

export interface AuthenticatedSession {
  readonly sessionId: string;
  readonly userId: string;
  readonly csrfTokenHash: string;
  readonly verifiedEmail?: string;
  readonly identityIssuer?: string;
  readonly recentIdentityAuthentication?: boolean;
}

/**
 * Resolves a presented token and slides the idle window in the same statement, so a
 * session cannot be observed alive and then used after it has expired.
 */
export async function authenticateSession(
  db: Kysely<DatabaseSchema>,
  sessionToken: string,
): Promise<AuthenticatedSession | undefined> {
  const session = await db
    .updateTable('sessions')
    .set({ last_seen_at: sql<Date>`now()` })
    .where('token_hash', '=', hashToken(sessionToken))
    .where('revoked_at', 'is', null)
    .where('absolute_expires_at', '>', sql<Date>`now()`)
    .where(
      'last_seen_at',
      '>',
      sql<Date>`now() - make_interval(secs => ${LIMITS.session.idleSeconds})`,
    )
    .returning([
      'id',
      'user_id',
      'csrf_token_hash',
      'verified_email',
      'identity_issuer',
      sql<boolean>`COALESCE(recent_identity_authenticated_at > now() - make_interval(secs => ${LIMITS.session.recentPasswordSeconds}), false)`.as(
        'identity_recent',
      ),
    ])
    .executeTakeFirst();

  return session === undefined
    ? undefined
    : {
        sessionId: session.id,
        userId: session.user_id,
        csrfTokenHash: session.csrf_token_hash,
        ...(session.verified_email ? { verifiedEmail: session.verified_email } : {}),
        ...(session.identity_issuer
          ? {
              identityIssuer: session.identity_issuer,
              recentIdentityAuthentication: session.identity_recent,
            }
          : {}),
      };
}

/**
 * Revokes rather than deletes: the row is the record that the session existed and was
 * ended, which a deleted row could not be.
 */
export async function revokeSession(db: Kysely<DatabaseSchema>, sessionId: string): Promise<void> {
  await db
    .updateTable('sessions')
    .set({ revoked_at: sql<Date>`now()` })
    .where('id', '=', sessionId)
    .where('revoked_at', 'is', null)
    .execute();
}

/**
 * Issues a new CSRF token for an existing session. Used when a browser arrives with a
 * valid session but without the token cookie it was bound to, which a cleared cookie
 * jar or a second tab can produce.
 */
export async function rebindCsrfToken(
  db: Kysely<DatabaseSchema>,
  sessionId: string,
): Promise<string> {
  const csrfToken = generateToken();
  await db
    .updateTable('sessions')
    .set({ csrf_token_hash: hashToken(csrfToken) })
    .where('id', '=', sessionId)
    .execute();
  return csrfToken;
}
