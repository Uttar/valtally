// tenancy-family: foundation
import { createHash, randomUUID } from 'node:crypto';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { IdentityLogout, VerifiedIdentity } from '../../identity-provider.js';
import type { DatabaseSchema } from '../database.js';
import { issueSession, revokeSession } from './sessions.js';
import { hashToken } from './tokens.js';

type Context = Transaction<DatabaseSchema>;
async function lock(trx: Context, issuer: string, kind: string, value: string) {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(jsonb_build_array(${issuer}::text,${kind}::text,${value}::text)::text, 0))`.execute(
    trx,
  );
}

/** Access owns local actors. Provider emails are never local identity keys. */
export function createFederatedAccess(db: Kysely<DatabaseSchema>, issuer: string) {
  function validate(identity: VerifiedIdentity) {
    if (
      identity.issuer !== issuer ||
      !identity.subject ||
      identity.subject.length > 255 ||
      !identity.providerSessionId ||
      identity.providerSessionId.length > 255 ||
      !Number.isSafeInteger(identity.authenticatedAt) ||
      identity.authenticatedAt <= 0 ||
      identity.authenticatedAt > Date.now() / 1000 + 30 ||
      (identity.confirmedAt !== undefined &&
        (!Number.isSafeInteger(identity.confirmedAt) ||
          identity.confirmedAt <= 0 ||
          identity.confirmedAt > Date.now() / 1000 + 30))
    )
      throw new Error('identity_invalid');
  }
  async function admit(trx: Context, identity: VerifiedIdentity) {
    validate(identity);
    await lock(trx, issuer, 'subject', identity.subject);
    await lock(trx, issuer, 'session', identity.providerSessionId);
    const digest = createHash('sha256')
      .update(issuer)
      .update('\0')
      .update(identity.subject)
      .digest('hex');
    if (
      await trx
        .selectFrom('users')
        .select('id')
        .where('deleted_identity_digest', '=', digest)
        .executeTakeFirst()
    )
      throw new Error('identity_session_revoked');
    const revoked = await trx
      .selectFrom('identity_logout_events')
      .select('event_hash')
      .where('issuer', '=', issuer)
      .where((eb) =>
        eb.or([
          eb('provider_session_id', '=', identity.providerSessionId),
          eb.and([
            eb('provider_session_id', 'is', null),
            eb('subject', '=', identity.subject),
            eb('issued_at', '>=', new Date(identity.authenticatedAt * 1000)),
          ]),
        ]),
      )
      .executeTakeFirst();
    if (revoked) throw new Error('identity_session_revoked');
  }
  return {
    async signIn(identity: VerifiedIdentity, replacesSessionId?: string) {
      return db.transaction().execute(async (trx) => {
        await admit(trx, identity);
        let user = await trx
          .selectFrom('users')
          .select(['id', 'username'])
          .where('identity_issuer', '=', issuer)
          .where('identity_subject', '=', identity.subject)
          .where('deleted_at', 'is', null)
          .executeTakeFirst();
        const created = !user;
        if (!user) {
          user = await trx
            .insertInto('users')
            .values({
              username: `user_${randomUUID().replaceAll('-', '')}`,
              password_hash: null,
              is_owner: false,
              identity_issuer: issuer,
              identity_subject: identity.subject,
            })
            .returning(['id', 'username'])
            .executeTakeFirstOrThrow();
          await trx
            .insertInto('identity_audit_events')
            .values({ user_id: user.id, action: 'account.created' })
            .execute();
        }
        if (replacesSessionId) await revokeSession(trx, replacesSessionId);
        const credentials = await issueSession(trx, user.id, {
          issuer: identity.issuer,
          subject: identity.subject,
          providerSessionId: identity.providerSessionId,
          authenticatedAt: identity.authenticatedAt,
          ...(identity.verifiedEmail === undefined
            ? {}
            : { verifiedEmail: identity.verifiedEmail }),
        });
        await trx
          .insertInto('identity_audit_events')
          .values({ user_id: user.id, action: 'session.created' })
          .execute();
        return { user, credentials, created };
      });
    },
    async reauthenticate(identity: VerifiedIdentity, sessionId: string, userId: string) {
      return db.transaction().execute(async (trx) => {
        await admit(trx, identity);
        const user = await trx
          .selectFrom('users')
          .select('id')
          .where('id', '=', userId)
          .where('identity_issuer', '=', issuer)
          .where('identity_subject', '=', identity.subject)
          .where('deleted_at', 'is', null)
          .executeTakeFirst();
        if (!user) throw new Error('identity_mismatch');
        // Replace the local session; never promote a stale, revoked or different session.
        const current = await trx
          .selectFrom('sessions')
          .select('id')
          .where('id', '=', sessionId)
          .where('user_id', '=', userId)
          .where('revoked_at', 'is', null)
          .where('absolute_expires_at', '>', sql<Date>`now()`)
          .where('last_seen_at', '>', sql<Date>`now() - interval '24 hours'`)
          .forUpdate()
          .executeTakeFirst();
        if (
          !current ||
          identity.confirmedAt === undefined ||
          identity.confirmedAt < Date.now() / 1000 - 180
        )
          throw new Error('identity_reauthentication_required');
        await revokeSession(trx, sessionId);
        const credentials = await issueSession(trx, userId, identity);
        await trx
          .insertInto('identity_audit_events')
          .values({ user_id: userId, action: 'session.reauthenticated' })
          .execute();
        return credentials;
      });
    },
    async logout(event: IdentityLogout) {
      if (event.issuer !== issuer || (!event.subject && !event.providerSessionId))
        throw new Error('identity_logout_invalid');
      await db.transaction().execute(async (trx) => {
        if (event.subject) await lock(trx, issuer, 'subject', event.subject);
        if (event.providerSessionId) await lock(trx, issuer, 'session', event.providerSessionId);
        await trx
          .deleteFrom('identity_logout_events')
          .where('received_at', '<', sql<Date>`now() - interval '1 day'`)
          .execute();
        await trx
          .insertInto('identity_logout_events')
          .values({
            issuer,
            event_hash: hashToken(event.eventId),
            subject: event.subject ?? null,
            provider_session_id: event.providerSessionId ?? null,
            issued_at: new Date(event.issuedAt * 1000),
          })
          .onConflict((conflict) => conflict.doNothing())
          .execute();
        let query = trx
          .updateTable('sessions')
          .set({ revoked_at: sql<Date>`now()` })
          .where('identity_issuer', '=', issuer)
          .where('revoked_at', 'is', null);
        if (event.providerSessionId)
          query = query.where('identity_session_id', '=', event.providerSessionId);
        else
          query = query
            .where(
              'user_id',
              'in',
              trx
                .selectFrom('users')
                .select('id')
                .where('identity_issuer', '=', issuer)
                .where('identity_subject', '=', event.subject!),
            )
            .where('identity_authenticated_at', '<=', new Date(event.issuedAt * 1000));
        await query.execute();
      });
    },
  };
}
