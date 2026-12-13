// tenancy-family: foundation
import { sql, type Kysely } from 'kysely';

import type { DatabaseSchema } from '../database.js';
import { LIMITS, loginCooldownSeconds } from '../limits.js';
import { hashToken } from './tokens.js';

/**
 * Login throttling, counted per account and per client address so that neither one
 * account under attack from many addresses nor one address guessing many accounts
 * escapes the limit.
 *
 * Subjects are stored as digests: the table only ever compares for equality, so
 * retaining an account name or an address in clear text would buy nothing and keep
 * an identifier that nothing needs.
 */

export interface ThrottleSubjects {
  readonly account: string;
  readonly address: string;
}

export function loginSubjects(username: string, clientAddress: string): ThrottleSubjects {
  return { account: hashToken(username), address: hashToken(clientAddress) };
}

const SCOPES = ['account', 'address'] as const;

function subjectHash(subjects: ThrottleSubjects, scope: (typeof SCOPES)[number]): string {
  return scope === 'account' ? subjects.account : subjects.address;
}

/** Seconds the caller must wait before another attempt is considered, or zero. */
export async function lockedSeconds(
  db: Kysely<DatabaseSchema>,
  subjects: ThrottleSubjects,
): Promise<number> {
  const locked = await db
    .selectFrom('login_throttle')
    .select(
      sql<number | null>`max(ceil(date_part('epoch', locked_until - now())))::int`.as(
        'retry_after',
      ),
    )
    .where('locked_until', '>', sql<Date>`now()`)
    .where((eb) =>
      eb.or([
        eb.and([eb('scope', '=', 'account'), eb('subject_hash', '=', subjects.account)]),
        eb.and([eb('scope', '=', 'address'), eb('subject_hash', '=', subjects.address)]),
      ]),
    )
    .executeTakeFirst();
  return locked?.retry_after ?? 0;
}

/**
 * Counts one failure against both scopes and returns the wait the caller has just
 * earned, so the attempt that crosses the limit is answered with the cooldown rather
 * than with another invitation to guess.
 */
export async function recordLoginFailure(
  db: Kysely<DatabaseSchema>,
  subjects: ThrottleSubjects,
): Promise<number> {
  let longestWait = 0;
  for (const scope of SCOPES) {
    const hash = subjectHash(subjects, scope);
    // A failure inside the current window extends it; the first failure after the
    // window has passed starts a new one.
    const counted = await db
      .insertInto('login_throttle')
      .values({
        scope,
        subject_hash: hash,
        failure_count: 1,
        window_started_at: sql<Date>`now()`,
        locked_until: null,
      })
      .onConflict((conflict) =>
        conflict.columns(['scope', 'subject_hash']).doUpdateSet({
          failure_count: sql<number>`CASE
            WHEN ${sql.ref('login_throttle.window_started_at')}
                 > now() - make_interval(secs => ${LIMITS.loginFailures.windowSeconds})
            THEN ${sql.ref('login_throttle.failure_count')} + 1 ELSE 1 END`,
          window_started_at: sql<Date>`CASE
            WHEN ${sql.ref('login_throttle.window_started_at')}
                 > now() - make_interval(secs => ${LIMITS.loginFailures.windowSeconds})
            THEN ${sql.ref('login_throttle.window_started_at')} ELSE now() END`,
        }),
      )
      .returning('failure_count')
      .executeTakeFirstOrThrow();

    const cooldown = loginCooldownSeconds(counted.failure_count);
    if (cooldown > 0) {
      await db
        .updateTable('login_throttle')
        .set({ locked_until: sql<Date>`now() + make_interval(secs => ${cooldown})` })
        .where('scope', '=', scope)
        .where('subject_hash', '=', hash)
        .execute();
      longestWait = Math.max(longestWait, cooldown);
    }
  }
  return longestWait;
}

/** A successful sign-in clears what the failed attempts before it accumulated. */
export async function clearLoginFailures(
  db: Kysely<DatabaseSchema>,
  subjects: ThrottleSubjects,
): Promise<void> {
  await db
    .deleteFrom('login_throttle')
    .where((eb) =>
      eb.or([
        eb.and([eb('scope', '=', 'account'), eb('subject_hash', '=', subjects.account)]),
        eb.and([eb('scope', '=', 'address'), eb('subject_hash', '=', subjects.address)]),
      ]),
    )
    .execute();
}
