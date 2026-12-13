// tenancy-family: PAT scope behavior
import { randomUUID } from 'node:crypto';

import { sql, type Kysely, type Transaction } from 'kysely';

import type { AuditWriter } from '../audit/service.js';
import type { DatabaseSchema } from '../database.js';
import { LIMITS } from '../limits.js';
import { enterActorContext, withTenantContext } from '../tenancy.js';
import {
  PAT_SCOPES,
  digestPatSecret,
  issuePatCredential,
  normalizePatScopes,
  parsePatCredential,
  patDigestsMatch,
  type PatScope,
} from './personal-access-token.js';

export interface PersonalAccessTokenMetadata {
  readonly id: string;
  readonly financialSpaceId: string;
  readonly prefix: string;
  readonly scopes: readonly PatScope[];
  readonly expiresAt: Date | null;
  readonly lastUsedAt: Date | null;
  readonly revokedAt: Date | null;
  readonly createdAt: Date;
}

export interface IssuePersonalAccessTokenCommand {
  readonly actorId: string;
  readonly sessionId: string;
  readonly financialSpaceId: string;
  readonly scopes?: readonly string[] | undefined;
  readonly expiresAt?: Date | null | undefined;
  readonly correlationId: string;
}

export interface RevokePersonalAccessTokenCommand {
  readonly actorId: string;
  readonly sessionId: string;
  readonly financialSpaceId: string;
  readonly tokenId: string;
  readonly correlationId: string;
}

type OwnerFailure = { readonly kind: 'not_found' };
type AuthenticationFailure = { readonly kind: 'authentication_required' };
type ValidationFailure = {
  readonly kind: 'validation_failed';
  readonly fields: readonly ('scopes' | 'expires_at')[];
};

export type IssuePersonalAccessTokenOutcome =
  | {
      readonly ok: true;
      readonly token: {
        readonly credential: string;
        readonly metadata: PersonalAccessTokenMetadata;
      };
    }
  | {
      readonly ok: false;
      readonly failure: OwnerFailure | AuthenticationFailure | ValidationFailure;
    };

export type ListPersonalAccessTokensOutcome =
  | {
      readonly ok: true;
      readonly tokens: readonly PersonalAccessTokenMetadata[];
      readonly nextCursor: string | null;
    }
  | { readonly ok: false; readonly failure: OwnerFailure };

export type RevokePersonalAccessTokenOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly failure: OwnerFailure | AuthenticationFailure };

export type PatAuthorizationFailure =
  | { readonly kind: 'invalid_credential' }
  | { readonly kind: 'not_found' }
  | { readonly kind: 'insufficient_scope' };

export interface PatAuthorizationCommand {
  readonly promotionDeadline?: number | undefined;
  readonly credential: string;
  readonly financialSpaceId: string;
  readonly requiredScopes: readonly PatScope[];
}

export interface PatPrincipal {
  readonly ownerUserId: string;
  readonly personalAccessTokenId: string;
  readonly allows: (scope: PatScope) => boolean;
}

export interface PersonalAccessTokensService {
  issue(command: IssuePersonalAccessTokenCommand): Promise<IssuePersonalAccessTokenOutcome>;
  list(command: {
    readonly actorId: string;
    readonly financialSpaceId: string;
    readonly cursor?: string | undefined;
    readonly limit: number;
  }): Promise<ListPersonalAccessTokensOutcome>;
  revoke(command: RevokePersonalAccessTokenCommand): Promise<RevokePersonalAccessTokenOutcome>;
  authorize<T>(
    command: PatAuthorizationCommand,
    run: (trx: Transaction<DatabaseSchema>, principal: PatPrincipal) => Promise<T>,
  ): Promise<
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly failure: PatAuthorizationFailure }
  >;
}

export interface PersonalAccessTokensServiceOptions {
  readonly db: Kysely<DatabaseSchema>;
  readonly masterKey: Buffer;
  readonly audit: AuditWriter;
}

class PatInvalidated extends Error {}

async function lockPatUse(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  prefix: string,
  exclusive = false,
): Promise<void> {
  const key = JSON.stringify(['personal_access_token', spaceId.toLowerCase(), prefix]);
  // Unlike compatible row locks, the advisory queue puts new uses behind a waiting revoke.
  if (exclusive) {
    await sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`.execute(trx);
  } else {
    await sql`select pg_advisory_xact_lock_shared(hashtextextended(${key}, 0))`.execute(trx);
  }
}

function metadata(row: {
  readonly id: string;
  readonly financial_space_id: string;
  readonly public_prefix: string;
  readonly scopes: readonly string[];
  readonly expires_at: Date | null;
  readonly last_used_at: Date | null;
  readonly revoked_at: Date | null;
  readonly created_at: Date;
}): PersonalAccessTokenMetadata {
  return {
    id: row.id,
    financialSpaceId: row.financial_space_id,
    prefix: row.public_prefix,
    scopes: row.scopes as readonly PatScope[],
    expiresAt: row.expires_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
  };
}

async function isMember(
  trx: Transaction<DatabaseSchema>,
  actorId: string,
  financialSpaceId: string,
): Promise<boolean> {
  return (
    (await trx
      .selectFrom('financial_space_members')
      .select('id')
      .where('financial_space_id', '=', financialSpaceId)
      .where('user_id', '=', actorId)
      .executeTakeFirst()) !== undefined
  );
}

export async function sessionAuthenticated(
  trx: Transaction<DatabaseSchema>,
  sessionId: string,
  actorId: string,
): Promise<boolean> {
  return (
    (await trx
      .selectFrom('sessions')
      .select('id')
      .where('id', '=', sessionId)
      .where('user_id', '=', actorId)
      .where('revoked_at', 'is', null)
      .where('absolute_expires_at', '>', sql<Date>`now()`)
      .where(
        'last_seen_at',
        '>',
        sql<Date>`now() - make_interval(secs => ${LIMITS.session.idleSeconds})`,
      )
      .executeTakeFirst()) !== undefined
  );
}

async function checkFutureExpiry(
  trx: Transaction<DatabaseSchema>,
  sessionId: string,
  expiresAt: Date,
): Promise<Date | undefined> {
  const checked = await trx
    .selectFrom('sessions')
    .select([sql<Date>`now()`.as('checked_at'), sql<boolean>`${expiresAt} > now()`.as('valid')])
    .where('id', '=', sessionId)
    .executeTakeFirst();
  return checked?.valid === true ? checked.checked_at : undefined;
}

async function insertPersonalAccessToken(
  trx: Transaction<DatabaseSchema>,
  masterKey: Buffer,
  audit: AuditWriter,
  command: {
    actorId: string;
    financialSpaceId: string;
    scopes: readonly PatScope[];
    expiresAt: Date | null;
    correlationId: string;
    createdAt?: Date | undefined;
    localConsole?: boolean;
  },
) {
  const issued = issuePatCredential(masterKey, command.financialSpaceId);
  const id = randomUUID();
  const row = await trx
    .insertInto('personal_access_tokens')
    .values({
      id,
      financial_space_id: command.financialSpaceId,
      public_prefix: issued.prefix,
      token_digest: issued.digest,
      local_agent: command.localConsole === true,
      scopes: command.scopes,
      expires_at: command.expiresAt,
      created_by: command.actorId,
      created_at: command.createdAt,
      updated_at: command.createdAt,
    })
    .returning([
      'id',
      'financial_space_id',
      'public_prefix',
      'scopes',
      'expires_at',
      'last_used_at',
      'revoked_at',
      'created_at',
    ])
    .executeTakeFirstOrThrow();
  await audit.append(trx, {
    kind: 'personal_access_token.issued',
    financialSpaceId: command.financialSpaceId,
    actorId: command.actorId,
    targetId: id,
    correlationId: command.correlationId,
    occurredAt: row.created_at,
    ...(command.localConsole ? { authentication: { mechanism: 'local_console' as const } } : {}),
  });
  return { credential: issued.token, metadata: metadata(row) };
}

export function createPersonalAccessTokensService({
  db,
  masterKey,
  audit,
}: PersonalAccessTokensServiceOptions): PersonalAccessTokensService {
  return {
    async issue(command) {
      const normalized = normalizePatScopes(command.scopes);
      if (!normalized.ok) {
        return { ok: false, failure: { kind: 'validation_failed', fields: ['scopes'] } };
      }
      const expiresAt = command.expiresAt ?? null;

      return withTenantContext(
        db,
        { financialSpaceId: command.financialSpaceId, actorId: command.actorId },
        async (trx) => {
          if (!(await isMember(trx, command.actorId, command.financialSpaceId))) {
            return { ok: false, failure: { kind: 'not_found' } };
          }
          if (!(await sessionAuthenticated(trx, command.sessionId, command.actorId))) {
            return { ok: false, failure: { kind: 'authentication_required' } };
          }
          const expiryCheckedAt =
            expiresAt === null
              ? undefined
              : await checkFutureExpiry(trx, command.sessionId, expiresAt);
          if (expiresAt !== null && expiryCheckedAt === undefined) {
            return {
              ok: false,
              failure: { kind: 'validation_failed', fields: ['expires_at'] },
            };
          }

          const token = await insertPersonalAccessToken(trx, masterKey, audit, {
            ...command,
            scopes: normalized.scopes,
            expiresAt,
            createdAt: expiryCheckedAt,
            localConsole: false,
          });
          return { ok: true, token };
        },
      );
    },

    async list(command) {
      return withTenantContext(
        db,
        { financialSpaceId: command.financialSpaceId, actorId: command.actorId },
        async (trx) => {
          if (!(await isMember(trx, command.actorId, command.financialSpaceId))) {
            return { ok: false, failure: { kind: 'not_found' } };
          }
          const limit = Math.min(command.limit, LIMITS.list.maximumPageSize);
          let query = trx
            .selectFrom('personal_access_tokens')
            .select([
              'id',
              'financial_space_id',
              'public_prefix',
              'scopes',
              'expires_at',
              'last_used_at',
              'revoked_at',
              'created_at',
            ])
            .where('financial_space_id', '=', command.financialSpaceId)
            .orderBy('id')
            .limit(limit + 1);
          if (command.cursor !== undefined) {
            query = query.where('id', '>', command.cursor);
          }
          const rows = await query.execute();
          const wanted = rows.slice(0, limit);
          const nextCursor = rows.length > limit ? (wanted[wanted.length - 1]?.id ?? null) : null;
          return { ok: true, tokens: wanted.map(metadata), nextCursor };
        },
      );
    },

    async revoke(command) {
      return withTenantContext(
        db,
        { financialSpaceId: command.financialSpaceId, actorId: command.actorId },
        async (trx) => {
          if (!(await isMember(trx, command.actorId, command.financialSpaceId))) {
            return { ok: false, failure: { kind: 'not_found' } };
          }
          if (!(await sessionAuthenticated(trx, command.sessionId, command.actorId))) {
            return { ok: false, failure: { kind: 'authentication_required' } };
          }
          const candidate = await trx
            .selectFrom('personal_access_tokens')
            .select('public_prefix')
            .where('financial_space_id', '=', command.financialSpaceId)
            .where('id', '=', command.tokenId)
            .where('revoked_at', 'is', null)
            .executeTakeFirst();
          if (!candidate) return { ok: false, failure: { kind: 'not_found' } };
          await lockPatUse(trx, command.financialSpaceId, candidate.public_prefix, true);
          // Active uses share the row; revocation must wait for all of them to finish.
          const token = await trx
            .selectFrom('personal_access_tokens')
            .select('id')
            .where('financial_space_id', '=', command.financialSpaceId)
            .where('id', '=', command.tokenId)
            .where('revoked_at', 'is', null)
            .forUpdate()
            .executeTakeFirst();
          if (!token) return { ok: false, failure: { kind: 'not_found' } };
          const revoked = await trx
            .updateTable('personal_access_tokens')
            .set({
              revoked_at: sql<Date>`clock_timestamp()`,
              updated_at: sql<Date>`clock_timestamp()`,
            })
            .where('financial_space_id', '=', command.financialSpaceId)
            .where('id', '=', command.tokenId)
            .where('revoked_at', 'is', null)
            .returning(['id', 'revoked_at'])
            .executeTakeFirst();
          if (revoked === undefined || revoked.revoked_at === null) {
            return { ok: false, failure: { kind: 'not_found' } };
          }
          await audit.append(trx, {
            kind: 'personal_access_token.revoked',
            financialSpaceId: command.financialSpaceId,
            actorId: command.actorId,
            targetId: command.tokenId,
            correlationId: command.correlationId,
            occurredAt: revoked.revoked_at,
          });
          return { ok: true };
        },
      );
    },

    async authorize(command, run) {
      const parsed = parsePatCredential(command.credential);
      if (parsed === undefined) {
        return { ok: false, failure: { kind: 'invalid_credential' } };
      }
      let candidateDigest: Buffer;
      try {
        candidateDigest = digestPatSecret(masterKey, parsed.spaceId, parsed.secret);
      } finally {
        parsed.secret.fill(0);
      }

      try {
        return await withTenantContext(
          db,
          { financialSpaceId: parsed.spaceId, promotionDeadline: command.promotionDeadline },
          async (trx) => {
            await lockPatUse(trx, parsed.spaceId, parsed.prefix);
            const row = await trx
              .selectFrom('personal_access_tokens')
              .select(['id', 'financial_space_id', 'token_digest', 'scopes', 'created_by'])
              .where('financial_space_id', '=', parsed.spaceId)
              .where('public_prefix', '=', parsed.prefix)
              .where('revoked_at', 'is', null)
              .where((eb) =>
                eb.or([
                  eb('expires_at', 'is', null),
                  eb('expires_at', '>', sql<Date>`clock_timestamp()`),
                ]),
              )
              .forKeyShare()
              .executeTakeFirst();
            if (row === undefined || !patDigestsMatch(row.token_digest, candidateDigest)) {
              return { ok: false, failure: { kind: 'invalid_credential' } };
            }
            if (command.financialSpaceId !== row.financial_space_id) {
              return { ok: false, failure: { kind: 'not_found' } };
            }
            const granted = new Set(row.scopes);
            if (command.requiredScopes.some((scope) => !granted.has(scope))) {
              return { ok: false, failure: { kind: 'insufficient_scope' } };
            }
            await enterActorContext(trx, row.created_by);
            if (!(await isMember(trx, row.created_by, row.financial_space_id)))
              return { ok: false, failure: { kind: 'not_found' } };

            const value = await run(trx, {
              ownerUserId: row.created_by,
              personalAccessTokenId: row.id,
              allows: (scope: PatScope) => granted.has(scope),
            });
            // The non-key update is compatible with other active uses' KEY SHARE locks.
            // Keep its exclusive lock only for the short tail before transaction commit.
            const touched = await trx
              .updateTable('personal_access_tokens')
              .set({
                last_used_at: sql<Date>`clock_timestamp()`,
                updated_at: sql<Date>`clock_timestamp()`,
              })
              .where('financial_space_id', '=', row.financial_space_id)
              .where('id', '=', row.id)
              .where('revoked_at', 'is', null)
              .where((eb) =>
                eb.or([
                  eb('expires_at', 'is', null),
                  eb('expires_at', '>', sql<Date>`clock_timestamp()`),
                ]),
              )
              .returning('id')
              .executeTakeFirst();
            if (touched === undefined) {
              // Never commit the action if an out-of-band authority change won this race.
              throw new PatInvalidated();
            }
            return { ok: true, value };
          },
        );
      } catch (error) {
        if (error instanceof PatInvalidated)
          return { ok: false, failure: { kind: 'invalid_credential' } };
        throw error;
      } finally {
        candidateDigest.fill(0);
      }
    },
  };
}

/** Console-only owner delegation. Never registered as an HTTP/PAT operation. */
export async function issueLocalAgentToken(
  options: PersonalAccessTokensServiceOptions,
  command: { actorId: string; financialSpaceId: string },
) {
  return withTenantContext(
    options.db,
    { actorId: command.actorId, financialSpaceId: command.financialSpaceId },
    async (trx) => {
      const owner = await trx
        .selectFrom('users')
        .select(sql<Date>`now() + interval '8 hours'`.as('expires_at'))
        .where('id', '=', command.actorId)
        .where('is_owner', '=', true)
        .executeTakeFirst();
      if (!owner || !(await isMember(trx, command.actorId, command.financialSpaceId)))
        throw new Error('local_owner_required');
      return insertPersonalAccessToken(trx, options.masterKey, options.audit, {
        ...command,
        scopes: PAT_SCOPES,
        expiresAt: owner.expires_at,
        correlationId: randomUUID(),
        localConsole: true,
      });
    },
  );
}

/** Revoke only grants attributable to the local console, leaving manual PATs intact. */
export async function revokeLocalAgentTokens(
  db: Kysely<DatabaseSchema>,
  audit: AuditWriter,
  command: { actorId: string; financialSpaceId: string },
): Promise<void> {
  await withTenantContext(
    db,
    { actorId: command.actorId, financialSpaceId: command.financialSpaceId },
    async (trx) => {
      const candidates = await trx
        .selectFrom('personal_access_tokens')
        .select(['id', 'public_prefix'])
        .where('financial_space_id', '=', command.financialSpaceId)
        .where('created_by', '=', command.actorId)
        .where('local_agent', '=', true)
        .where('revoked_at', 'is', null)
        .orderBy('id')
        .execute();
      if (!candidates.length) return;
      for (const token of candidates)
        await lockPatUse(trx, command.financialSpaceId, token.public_prefix, true);
      const tokens = await trx
        .selectFrom('personal_access_tokens')
        .select('id')
        .where('financial_space_id', '=', command.financialSpaceId)
        .where(
          'id',
          'in',
          candidates.map((token) => token.id),
        )
        .where('revoked_at', 'is', null)
        .orderBy('id')
        .forUpdate()
        .execute();
      if (!tokens.length) return;
      const revoked = await trx
        .updateTable('personal_access_tokens')
        .set({ revoked_at: sql<Date>`clock_timestamp()`, updated_at: sql<Date>`clock_timestamp()` })
        .where('financial_space_id', '=', command.financialSpaceId)
        .where('created_by', '=', command.actorId)
        .where('local_agent', '=', true)
        .where('revoked_at', 'is', null)
        .where(
          'id',
          'in',
          tokens.map((token) => token.id),
        )
        .returning(['id', 'revoked_at'])
        .execute();
      for (const token of revoked)
        await audit.append(trx, {
          ...command,
          kind: 'personal_access_token.revoked',
          targetId: token.id,
          correlationId: randomUUID(),
          occurredAt: token.revoked_at!,
          authentication: { mechanism: 'local_console' },
        });
    },
  );
}
