import { configureSpacePlanPolicy, spacePlanPolicy } from './space-plan.js';
// tenancy-family: foundation
import { sql, type Kysely, type Transaction } from 'kysely';
import type { IdentityProvider } from '../../identity-provider.js';
import type { DirectoryUser } from '../../operator-directory.js';
import type { DatabaseSchema } from '../database.js';
import { LIMITS } from '../limits.js';
import { readOperatorUsage, type MonitoringModule, type OperatorUsage } from './operator-usage.js';
import { enterActorContext } from '../tenancy.js';
import type { AuthenticatedSession } from './sessions.js';
import { createPluginAccessService, type PluginAccessService } from './plugin-access.js';
import { emptyRegistration, emptyStatistics, addAccountUsage } from './operator-statistics.js';

export class OperatorRefused extends Error {
  constructor(readonly code: 'not_found' | 'authentication_required' | 'insufficient_scope') {
    super(code);
  }
}
export interface DirectorySearch {
  search: string;
  offset: number;
  cohort: 'customers' | 'all';
  status: 'all' | 'verified' | 'unverified' | 'disabled' | 'not_admitted';
}
export function selectDirectory(
  users: readonly DirectoryUser[],
  query: DirectorySearch,
  admitted: ReadonlySet<string>,
  now: number,
) {
  const cohort = users.filter((user) => query.cohort === 'all' || !user.internal);
  const needle = query.search.trim().toLocaleLowerCase('en');
  const matches = cohort
    .filter(
      (user) =>
        (!needle ||
          [user.subject, user.email, user.name].some((value) =>
            value?.toLocaleLowerCase('en').includes(needle),
          )) &&
        (query.status === 'all' ||
          (query.status === 'verified' && user.email_verified) ||
          (query.status === 'unverified' && !user.email_verified) ||
          (query.status === 'disabled' && !user.enabled) ||
          (query.status === 'not_admitted' && !admitted.has(user.subject))),
    )
    .sort(
      (a, b) =>
        (b.registered_at ?? '').localeCompare(a.registered_at ?? '') ||
        a.subject.localeCompare(b.subject),
    );
  const since = (days: number) =>
    cohort.filter(
      (user) =>
        user.registered_at !== null && Date.parse(user.registered_at) >= now - days * 86400000,
    ).length;
  return {
    summary: {
      registered: cohort.length,
      verified: cohort.filter((user) => user.email_verified).length,
      new_7_days: since(7),
      new_30_days: since(30),
      admitted: cohort.filter((user) => admitted.has(user.subject)).length,
      unknown_registration: cohort.filter((user) => user.registered_at === null).length,
    },
    filtered_total: matches.length,
    page: matches.slice(query.offset, query.offset + 50),
  };
}

/** Access authorizes and audits aggregate-only reads through existing domain owners. */
export function createOperatorMonitoring(
  db: Kysely<DatabaseSchema>,
  provider: IdentityProvider | undefined,
  modules: readonly MonitoringModule[] = [],
  pluginAccess: PluginAccessService = createPluginAccessService(db),
) {
  async function sessionRow(trx: Transaction<DatabaseSchema>, session: AuthenticatedSession) {
    const row = await trx
      .selectFrom('sessions')
      .select([
        'user_id',
        sql<Date>`LEAST(absolute_expires_at, last_seen_at + make_interval(secs => ${LIMITS.session.idleSeconds}))`.as(
          'access_expires_at',
        ),
      ])
      .where('id', '=', session.sessionId)
      .where('user_id', '=', session.userId)
      .where('identity_issuer', '=', provider!.issuer)
      .where('revoked_at', 'is', null)
      .where('absolute_expires_at', '>', sql<Date>`clock_timestamp()`)
      .where(
        'last_seen_at',
        '>',
        sql<Date>`clock_timestamp() - make_interval(secs => ${LIMITS.session.idleSeconds})`,
      )
      .forShare()
      .executeTakeFirst();
    if (!row) throw new OperatorRefused('authentication_required');
    return row.access_expires_at.toISOString();
  }
  async function authorize(session: AuthenticatedSession | undefined) {
    if (!provider?.operatorDirectory) throw new OperatorRefused('not_found');
    if (!session) throw new OperatorRefused('authentication_required');
    if (session.identityIssuer !== provider.issuer) throw new OperatorRefused('insufficient_scope');
    const user = await db
      .selectFrom('users')
      .select('identity_subject')
      .where('id', '=', session.userId)
      .where('identity_issuer', '=', provider.issuer)
      .executeTakeFirst();
    if (
      !user?.identity_subject ||
      !(await provider.operatorDirectory.authorize(user.identity_subject))
    )
      throw new OperatorRefused('insufficient_scope');
    await db.transaction().execute((trx) => sessionRow(trx, session));
    return session;
  }
  async function authorized<T>(
    session: AuthenticatedSession | undefined,
    run: (trx: Transaction<DatabaseSchema>, actor: AuthenticatedSession) => Promise<T>,
  ) {
    const actor = await authorize(session);
    return db.transaction().execute(async (trx) => {
      configureSpacePlanPolicy(trx, spacePlanPolicy(db));
      await sql`SET LOCAL transaction_timeout = '5s'`.execute(trx);
      await sessionRow(trx, actor);
      const result = await run(trx, actor);
      await sessionRow(trx, actor);
      return result;
    });
  }
  async function savedStatistics(trx: Transaction<DatabaseSchema>) {
    const row = await trx
      .selectFrom('operator_statistics')
      .selectAll()
      .where('identity_issuer', '=', provider!.issuer)
      .executeTakeFirst();
    return row
      ? {
          counts: row.counts,
          observed_at: row.observed_at.toISOString(),
          started_at: row.started_at.toISOString(),
        }
      : null;
  }
  async function audit(
    trx: Transaction<DatabaseSchema>,
    actor: AuthenticatedSession,
    action: 'statistics.read' | 'statistics.refresh',
  ) {
    await enterActorContext(trx, actor.userId);
    await trx
      .insertInto('operator_read_audit')
      .values({
        operator_user_id: actor.userId,
        action,
        returned_count: 0,
      })
      .execute();
  }
  return {
    authorize,
    authorized,
    async access(session: AuthenticatedSession | undefined) {
      const actor = await authorize(session);
      return db
        .transaction()
        .execute(async (trx) => ({ access_expires_at: await sessionRow(trx, actor) }));
    },
    async search(session: AuthenticatedSession | undefined, query: DirectorySearch) {
      const actor = await authorize(session);
      const key = query.search.trim();
      let directory: readonly DirectoryUser[] = [];
      if (key && query.offset === 0) {
        const find = provider!.operatorDirectory!.find;
        if (!find) throw new Error('operator_lookup_unavailable');
        let subject = key;
        if (/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(key)) {
          const local = await db
            .selectFrom('users')
            .select('identity_subject')
            .where('id', '=', key)
            .where('identity_issuer', '=', provider!.issuer)
            .executeTakeFirst();
          subject = local?.identity_subject ?? key;
        }
        const entry = await find(key.includes('@') ? { email: key } : { subject });
        if (entry) directory = [entry];
      }
      // Recheck role after the potentially slow snapshot, and session inside the read transaction.
      await authorize(actor);
      return db.transaction().execute(async (trx) => {
        configureSpacePlanPolicy(trx, spacePlanPolicy(db));
        // PostgreSQL 17 bounds the entire page, including all tenant-scoped counts.
        await sql`SET LOCAL transaction_timeout = '5s'`.execute(trx);
        await sessionRow(trx, actor);
        const subjects = directory.map((user) => user.subject);
        const local = subjects.length
          ? await trx
              .selectFrom('users')
              .select(['id', 'identity_subject', 'created_at'])
              .where('identity_issuer', '=', provider!.issuer)
              .where('identity_subject', 'in', subjects)
              .execute()
          : [];
        const mapped = new Map(local.map((user) => [user.identity_subject!, user]));
        const selected = selectDirectory(
          directory,
          { ...query, search: '' },
          new Set(mapped.keys()),
          Date.now(),
        );
        const saved = await savedStatistics(trx);
        const ids = selected.page.flatMap((user) => mapped.get(user.subject)?.id ?? []);
        const logins = ids.length
          ? await trx
              .selectFrom('identity_audit_events')
              .select(['user_id', sql<Date>`max(created_at)`.as('at')])
              .where('user_id', 'in', ids)
              .where('action', '=', 'session.created')
              .groupBy('user_id')
              .execute()
          : [];
        const requests = ids.length
          ? await trx
              .selectFrom('sessions')
              .select(['user_id', sql<Date>`max(last_seen_at)`.as('at')])
              .where('user_id', 'in', ids)
              .groupBy('user_id')
              .execute()
          : [];
        const preferences = ids.length
          ? await trx
              .selectFrom('user_preferences')
              .select(['user_id', 'ui_locale'])
              .where('user_id', 'in', ids)
              .execute()
          : [];
        const users = [];
        for (const entry of selected.page) {
          const user = mapped.get(entry.subject);
          let membership = false;
          let usage: OperatorUsage | null = null;
          if (user) {
            const result = await readOperatorUsage(trx, user.id, modules, pluginAccess);
            membership = result.hasMembership;
            usage = result.usage;
          }
          users.push({
            ...entry,
            user_id: user?.id ?? null,
            first_app_entry_at: user?.created_at.toISOString() ?? null,
            last_app_login_at:
              logins.find((row) => row.user_id === user?.id)?.at.toISOString() ?? null,
            last_authenticated_request_at:
              requests.find((row) => row.user_id === user?.id)?.at.toISOString() ?? null,
            ui_locale: preferences.find((row) => row.user_id === user?.id)?.ui_locale ?? null,
            has_space_membership: membership,
            usage,
          });
        }
        const expires = await sessionRow(trx, actor);
        await enterActorContext(trx, actor.userId);
        // Audit must commit before any account data can be released. No search/email payload.
        await trx
          .insertInto('operator_read_audit')
          .values({
            operator_user_id: actor.userId,
            action: 'directory.read',
            returned_count: users.length,
          })
          .execute();
        return {
          summary: saved
            ? {
                registered: saved.counts.registered,
                verified: saved.counts.verified,
                new_7_days: saved.counts.new_7_days,
                new_30_days: saved.counts.new_30_days,
                admitted: saved.counts.admitted,
                unknown_registration: saved.counts.unknown_registration,
              }
            : { ...emptyRegistration },
          filtered_total: selected.filtered_total,
          users,
          observed_at: new Date().toISOString(),
          access_expires_at: expires,
          next_offset:
            query.offset + users.length < selected.filtered_total
              ? query.offset + users.length
              : null,
        };
      });
    },
    async statistics(session: AuthenticatedSession | undefined) {
      return authorized(session, async (trx, actor) => {
        const statistics = await savedStatistics(trx);
        await audit(trx, actor, 'statistics.read');
        return { statistics, access_expires_at: await sessionRow(trx, actor) };
      });
    },
    async refreshStatistics(session: AuthenticatedSession | undefined) {
      const actor = await authorize(session);
      const started = new Date();
      const withinDeadline = () => {
        if (Date.now() - started.getTime() >= 60_000)
          throw new Error('operator_statistics_unavailable');
      };
      const directory = await provider!.operatorDirectory!.users();
      if (
        directory.length > 1000 ||
        new Set(directory.map((entry) => entry.subject)).size !== directory.length
      )
        throw new Error('operator_statistics_unavailable');
      const counts = emptyStatistics();
      const admitted = new Set<string>();
      const ownedSpaces = new Set<string>();
      for (let offset = 0; offset < directory.length; offset += 50) {
        withinDeadline();
        const subjects = directory.slice(offset, offset + 50).map((entry) => entry.subject);
        await authorized(actor, async (trx) => {
          const users = await trx
            .selectFrom('users')
            .select(['id', 'identity_subject'])
            .where('identity_issuer', '=', provider!.issuer)
            .where('identity_subject', 'in', subjects)
            .execute();
          for (const user of users) {
            admitted.add(user.identity_subject!);
            const result = await readOperatorUsage(
              trx,
              user.id,
              modules,
              pluginAccess,
              ownedSpaces,
            );
            addAccountUsage(counts, result.usage);
          }
        });
      }
      Object.assign(
        counts,
        selectDirectory(
          directory,
          { search: '', offset: 0, cohort: 'all', status: 'all' },
          admitted,
          started.getTime(),
        ).summary,
      );
      withinDeadline();
      return authorized(actor, async (trx, current) => {
        withinDeadline();
        const observed = new Date();
        const saved = await trx
          .insertInto('operator_statistics')
          .values({
            identity_issuer: provider!.issuer,
            counts: JSON.stringify(counts),
            started_at: started,
            observed_at: observed,
          })
          .onConflict((oc) =>
            oc
              .column('identity_issuer')
              .doUpdateSet({
                counts: JSON.stringify(counts),
                started_at: started,
                observed_at: observed,
              })
              .where('operator_statistics.started_at', '<', started),
          )
          .returning('identity_issuer')
          .executeTakeFirst();
        if (!saved) throw new Error('operator_statistics_refresh_superseded');
        await audit(trx, current, 'statistics.refresh');
        return {
          statistics: {
            counts,
            started_at: started.toISOString(),
            observed_at: observed.toISOString(),
          },
          access_expires_at: await sessionRow(trx, current),
        };
      });
    },
  };
}
