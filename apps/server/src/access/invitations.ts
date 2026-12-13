// tenancy-family: foundation
import { sql, type Kysely, type Transaction } from 'kysely';
import type { IdentityProvider } from '../../identity-provider.js';
import { sqlstateOf, type DatabaseSchema } from '../database.js';
import { enterSpaceContext, withTenantContext } from '../tenancy.js';
import { LIMITS } from '../limits.js';

export function invitationEmail(value: string): string | undefined {
  const email = value.trim().toLowerCase();
  return email.length <= 254 &&
    /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/.test(email)
    ? email
    : undefined;
}
export class InvitationFailure extends Error {
  constructor(
    readonly code:
      | 'not_found'
      | 'validation_failed'
      | 'idempotency_conflict'
      | 'idempotency_in_progress'
      | 'precondition_failed'
      | 'authentication_required'
      | 'invitation_limit'
      | 'invitation_unavailable',
  ) {
    super(code);
  }
}
type Context = Transaction<DatabaseSchema>;
export function createInvitations(
  db: Kysely<DatabaseSchema>,
  provider: IdentityProvider | undefined,
) {
  async function emailAvailable() {
    if (!provider?.sendSpaceInvitation) return false;
    try {
      return provider.spaceInvitationAvailable ? await provider.spaceInvitationAvailable() : true;
    } catch {
      return false;
    }
  }
  async function space(trx: Context, spaceId: string) {
    const row = await trx
      .selectFrom('financial_spaces')
      .select(['id', 'name', 'default_locale'])
      .where('id', '=', spaceId)
      .where('archived_at', 'is', null)
      .forUpdate()
      .executeTakeFirst();
    if (!row) throw new InvitationFailure('not_found');
    return row;
  }
  async function owner(trx: Context, actor: string, spaceId: string) {
    const row = await space(trx, spaceId);
    const member = await trx
      .selectFrom('financial_space_members')
      .select('role')
      .where('financial_space_id', '=', spaceId)
      .where('user_id', '=', actor)
      .executeTakeFirst();
    if (member?.role !== 'owner') throw new InvitationFailure('not_found');
    return row;
  }
  async function event(
    trx: Context,
    actor: string,
    spaceId: string,
    id: string,
    kind: 'invited' | 'accepted' | 'revoked' | 'resent',
  ) {
    await trx
      .insertInto('space_access_events')
      .values({ financial_space_id: spaceId, invitation_id: id, actor_id: actor, kind })
      .execute();
  }
  async function recipient(trx: Context, actor: string, sessionId: string) {
    // Account erasure locks the actor before its session and space roots.
    const live = await sql<{
      live: boolean;
    }>`select public.valtally_lock_live_actor(${actor}::uuid, false) as live`.execute(trx);
    if (!live.rows[0]?.live) throw new InvitationFailure('authentication_required');
    // Recheck the live session inside the grant transaction, including its verified email.
    const session = await trx
      .selectFrom('sessions')
      .select('verified_email')
      .where('id', '=', sessionId)
      .where('user_id', '=', actor)
      .where('identity_issuer', '=', provider?.issuer ?? '')
      .where('revoked_at', 'is', null)
      .where('absolute_expires_at', '>', sql<Date>`now()`)
      .where(
        'last_seen_at',
        '>',
        sql<Date>`now() - make_interval(secs => ${LIMITS.session.idleSeconds})`,
      )
      .forShare()
      .executeTakeFirst();
    const email = session?.verified_email ? invitationEmail(session.verified_email) : undefined;
    if (!email) throw new InvitationFailure('authentication_required');
    await sql`select set_config('valtally.invitee_email', ${email}, true)`.execute(trx);
    return email;
  }
  async function deliver(
    actor: string,
    spaceId: string,
    id: string,
    email: string,
    locale: string,
    attempt: number,
  ) {
    let delivery: 'sent' | 'failed' = 'sent';
    try {
      await provider!.sendSpaceInvitation!(
        email,
        locale === 'fr' ? 'fr' : locale === 'ru' ? 'ru' : 'en',
      );
    } catch {
      delivery = 'failed';
    }
    await withTenantContext(db, { actorId: actor, financialSpaceId: spaceId }, async (trx) => {
      await trx
        .updateTable('space_invitations')
        .set({ delivery })
        .where('financial_space_id', '=', spaceId)
        .where('id', '=', id)
        .where('send_count', '=', attempt)
        .execute();
    });
    return { delivery };
  }
  return {
    async list(actor: string, spaceId: string) {
      const emailEnabled = await emailAvailable();
      return withTenantContext(db, { actorId: actor, financialSpaceId: spaceId }, async (trx) => {
        await space(trx, spaceId);
        const membership = await trx
          .selectFrom('financial_space_members')
          .select('role')
          .where('financial_space_id', '=', spaceId)
          .where('user_id', '=', actor)
          .executeTakeFirst();
        if (!membership) throw new InvitationFailure('not_found');
        const members = await trx
          .selectFrom('financial_space_members')
          .select(['user_id', 'role', 'access_id'])
          .where('financial_space_id', '=', spaceId)
          .orderBy('created_at')
          .limit(100)
          .execute();
        const invitations =
          membership.role === 'owner'
            ? await trx
                .selectFrom('space_invitations')
                .select(['id', 'recipient_email', 'delivery', 'expires_at', 'accepted_by'])
                .where('financial_space_id', '=', spaceId)
                .where('revoked_at', 'is', null)
                .where((eb) =>
                  eb.or([
                    eb('expires_at', '>', sql<Date>`now()`),
                    eb('accepted_by', 'is not', null),
                  ]),
                )
                .orderBy('created_at', 'desc')
                .limit(100)
                .execute()
            : [];
        return {
          role: membership.role,
          email_enabled: emailEnabled,
          members,
          invitations: invitations.map((row) => ({
            ...row,
            expires_at: row.expires_at.toISOString(),
          })),
        };
      });
    },
    async invite(actor: string, spaceId: string, id: string, input: string) {
      if (!(await emailAvailable())) throw new InvitationFailure('invitation_unavailable');
      const email = invitationEmail(input);
      if (!email) throw new InvitationFailure('validation_failed');
      const result = await withTenantContext(
        db,
        { actorId: actor, financialSpaceId: spaceId },
        async (trx) => {
          const current = await owner(trx, actor, spaceId);
          const previous = await trx
            .selectFrom('space_invitations')
            .select(['recipient_email', 'delivery'])
            .where('financial_space_id', '=', spaceId)
            .where('id', '=', id)
            .executeTakeFirst();
          if (previous) {
            if (previous.recipient_email !== email)
              throw new InvitationFailure('idempotency_conflict');
            return { delivery: previous.delivery };
          }
          const recent = await trx
            .selectFrom('space_invitations')
            .select('id')
            .where('financial_space_id', '=', spaceId)
            .where('created_at', '>', sql<Date>`now() - interval '7 days'`)
            .limit(20)
            .execute();
          const duplicate = await trx
            .selectFrom('space_invitations')
            .select('id')
            .where('financial_space_id', '=', spaceId)
            .where('recipient_email', '=', email)
            .where('accepted_by', 'is', null)
            .where('revoked_at', 'is', null)
            .where('expires_at', '>', sql<Date>`now()`)
            .executeTakeFirst();
          if (recent.length >= 20 || duplicate) throw new InvitationFailure('invitation_limit');
          await trx
            .insertInto('space_invitations')
            .values({ financial_space_id: spaceId, id, recipient_email: email, created_by: actor })
            .execute();
          await event(trx, actor, spaceId, id, 'invited');
          return { locale: current.default_locale };
        },
      );
      return 'delivery' in result
        ? { delivery: result.delivery }
        : deliver(actor, spaceId, id, email, result.locale, 1);
    },
    async resend(actor: string, spaceId: string, id: string) {
      if (!(await emailAvailable())) throw new InvitationFailure('invitation_unavailable');
      const mail = await withTenantContext(
        db,
        { actorId: actor, financialSpaceId: spaceId },
        async (trx) => {
          const current = await owner(trx, actor, spaceId);
          const invitation = await trx
            .updateTable('space_invitations')
            .set({
              last_sent_at: sql<Date>`now()`,
              send_count: sql<number>`send_count + 1`,
              delivery: 'pending',
            })
            .where('financial_space_id', '=', spaceId)
            .where('id', '=', id)
            .where('accepted_by', 'is', null)
            .where('revoked_at', 'is', null)
            .where('expires_at', '>', sql<Date>`now()`)
            .where('last_sent_at', '<', sql<Date>`now() - interval '1 minute'`)
            .where('send_count', '<', 5)
            .returning(['recipient_email', 'send_count'])
            .executeTakeFirst();
          if (!invitation) throw new InvitationFailure('invitation_limit');
          await event(trx, actor, spaceId, id, 'resent');
          return { ...invitation, locale: current.default_locale };
        },
      );
      return deliver(actor, spaceId, id, mail.recipient_email, mail.locale, mail.send_count);
    },
    async revoke(actor: string, spaceId: string, id: string) {
      return withTenantContext(db, { actorId: actor, financialSpaceId: spaceId }, async (trx) => {
        await owner(trx, actor, spaceId);
        const row = await trx
          .selectFrom('space_invitations')
          .select(['revoked_at', 'accepted_by'])
          .where('financial_space_id', '=', spaceId)
          .where('id', '=', id)
          .executeTakeFirst();
        if (!row || row.accepted_by) throw new InvitationFailure('not_found');
        if (!row.revoked_at) {
          await trx
            .updateTable('space_invitations')
            .set({ revoked_at: sql<Date>`now()` })
            .where('financial_space_id', '=', spaceId)
            .where('id', '=', id)
            .execute();
          await event(trx, actor, spaceId, id, 'revoked');
        }
        return {};
      });
    },
    async inbox(actor: string, sessionId: string) {
      return withTenantContext(db, { actorId: actor }, async (trx) => {
        const email = await recipient(trx, actor, sessionId);
        const invitations = await trx
          .selectFrom('space_invitations')
          .select(['id', 'financial_space_id', 'expires_at'])
          .where('recipient_email', '=', email)
          .where('accepted_by', 'is', null)
          .where('revoked_at', 'is', null)
          .where('expires_at', '>', sql<Date>`now()`)
          .orderBy('created_at', 'desc')
          .limit(100)
          .execute();
        const rows = [];
        for (const invitation of invitations) {
          await enterSpaceContext(trx, invitation.financial_space_id);
          const active = await trx
            .selectFrom('financial_spaces')
            .select('name')
            .where('id', '=', invitation.financial_space_id)
            .where('archived_at', 'is', null)
            .executeTakeFirst();
          if (active)
            rows.push({
              ...invitation,
              space_name: active.name,
              expires_at: invitation.expires_at.toISOString(),
            });
        }
        return { invitations: rows };
      });
    },
    async revokeMember(
      actor: string,
      sessionId: string,
      spaceId: string,
      memberId: string,
      expectedAccessId: string,
    ) {
      // A late credential may be in use after the initial SQL lock scan. The
      // lifecycle's NOWAIT rescan aborts that entire transaction, including its
      // departure and audit. Retry from fresh authority, never just its tail.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          return await withTenantContext(
            db,
            { actorId: actor, financialSpaceId: spaceId },
            async (trx) => {
              const result = await sql<{
                result: 'revoked' | InvitationFailure['code'];
              }>`select public.valtally_revoke_space_member(${actor}::uuid, ${sessionId}::uuid, ${spaceId}::uuid, ${memberId}::uuid, ${expectedAccessId}::uuid) as result`.execute(
                trx,
              );
              const code = result.rows[0]?.result;
              if (code !== 'revoked') throw new InvitationFailure(code ?? 'not_found');
              return {};
            },
          );
        } catch (error) {
          if (sqlstateOf(error) !== '55P03') throw error;
          if (attempt === 2) throw new InvitationFailure('idempotency_in_progress');
        }
      }
      throw new InvitationFailure('idempotency_in_progress');
    },
    async accept(actor: string, sessionId: string, spaceId: string, id: string) {
      return withTenantContext(db, { actorId: actor, financialSpaceId: spaceId }, async (trx) => {
        await recipient(trx, actor, sessionId);
        const result = await sql<{
          result: 'accepted' | InvitationFailure['code'];
        }>`select public.valtally_accept_space_invitation(${actor}::uuid, ${sessionId}::uuid, ${spaceId}::uuid, ${id}::uuid) as result`.execute(
          trx,
        );
        const code = result.rows[0]?.result;
        if (code !== 'accepted') throw new InvitationFailure(code ?? 'not_found');
        return { financial_space_id: spaceId };
      });
    },
  };
}
