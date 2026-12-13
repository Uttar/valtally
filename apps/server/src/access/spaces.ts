import { ensureSpacePlan, spacePlanPolicy } from './space-plan.js';
import { supportedNativeCrypto } from '../assets/valuation.js';
import { createMutationResults, sha256 } from '../commands/results.js';
import { randomUUID } from 'node:crypto';
import { createAuditWriter } from '../audit/service.js';
import { createOutboxWriter } from '../events/outbox.js';
// tenancy-family: foundation

import { sql, type Kysely, type Transaction } from 'kysely';

import type { AssetIdentity, AssetsService } from '../assets/service.js';
import type { DatabaseSchema } from '../database.js';
import { isUiLocale, requireUiLocale, type UiLocale } from '../locales.js';
import { enterSpaceContext, withTenantContext } from '../tenancy.js';
import { createDefaultCategoriesInContext } from '../ledger/default-categories.js';

/**
 * The Spaces & Access application service for financial spaces and memberships.
 *
 * It writes `financial_spaces` and `financial_space_members` and never `assets`: a base
 * reporting asset is created by asking the Assets module inside this service's own unit
 * of work, so the space, its asset, and the owner's membership commit together or not
 * at all.
 */

export interface SpaceView {
  readonly id: string;
  readonly name: string;
  readonly timezone: string;
  readonly defaultLocale: UiLocale;
  readonly baseAsset: AssetIdentity;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  /** Advanced by a settings change, and what an entity tag names. */
  readonly version: number;
}

/**
 * One page of spaces. The cursor is the identifier of the last space handed out, which
 * is stable because identifiers never change and the order never depends on a value a
 * settings change can move.
 */
export interface SpacePage {
  readonly cursor?: string | undefined;
  readonly limit: number;
}

export interface SpacePageResult {
  readonly spaces: readonly SpaceView[];
  readonly nextCursor: string | null;
}

export type SpaceField =
  'name' | 'timezone' | 'default_locale' | 'base_asset.code' | 'base_asset_id';

export interface CreateSpaceCommand {
  readonly userId: string;
  readonly name?: string | undefined;
  readonly timezone: string;
  readonly defaultLocale: UiLocale;
  readonly baseAssetCode: string;
}

export type CreateSpaceFailure =
  | { readonly kind: 'validation_failed'; readonly fields: readonly SpaceField[] }
  | { readonly kind: 'space_exists' };

export interface UpdateSpaceSettingsCommand {
  readonly userId: string;
  readonly spaceId: string;
  /** The version the caller believes is current. The write refuses if it is not. */
  readonly expectedVersion: number;
  readonly baseAssetId?: string | undefined;
  readonly name?: string | undefined;
  readonly timezone?: string | undefined;
  readonly defaultLocale?: UiLocale | undefined;
}

export type UpdateSpaceFailure =
  | { readonly kind: 'validation_failed'; readonly fields: readonly SpaceField[] }
  | { readonly kind: 'not_found' }
  | { readonly kind: 'precondition_failed' };

export type UpdateSpaceOutcome =
  | { readonly ok: true; readonly space: SpaceView }
  | { readonly ok: false; readonly failure: UpdateSpaceFailure };

export type CreateSpaceOutcome =
  | { readonly ok: true; readonly space: SpaceView }
  | { readonly ok: false; readonly failure: CreateSpaceFailure };

export interface SpacesService {
  /** The active personal and shared spaces this actor belongs to. */
  listForActor(userId: string, page: SpacePage): Promise<SpacePageResult>;
  create(command: CreateSpaceCommand): Promise<CreateSpaceOutcome>;
  /** One space, or nothing at all when this actor is not a member of it. */
  readForActor(userId: string, spaceId: string): Promise<SpaceView | undefined>;
  /** Reads after another Access service has authenticated inside this space transaction. */
  readInContext(trx: Transaction<DatabaseSchema>, spaceId: string): Promise<SpaceView | undefined>;
  /** Rechecks space ownership inside another module's existing unit of work. */
  isMember(trx: Transaction<DatabaseSchema>, userId: string, spaceId: string): Promise<boolean>;
  updateSettings(command: UpdateSpaceSettingsCommand): Promise<UpdateSpaceOutcome>;
}

/** IANA zone names, as the runtime's own CLDR data knows them. */
const TIME_ZONES = new Set([...Intl.supportedValuesOf('timeZone'), 'UTC']);

export function isKnownTimeZone(value: string): boolean {
  return TIME_ZONES.has(value);
}

const MAXIMUM_NAME_LENGTH = 80;

class SpaceRefused extends Error {
  readonly failure: CreateSpaceFailure;

  constructor(failure: CreateSpaceFailure) {
    super(`space refused: ${failure.kind}`);
    this.name = 'SpaceRefused';
    this.failure = failure;
  }
}

export interface SpacesServiceOptions {
  readonly db: Kysely<DatabaseSchema>;
  readonly assets: AssetsService;
}

/** The settings a space exposes, and what makes each of them unacceptable. */
function settingViolations(settings: {
  readonly name?: string | undefined;
  readonly timezone?: string | undefined;
  readonly defaultLocale?: string | undefined;
}): SpaceField[] {
  const fields: SpaceField[] = [];
  if (settings.name !== undefined) {
    if (settings.name.trim().length === 0 || settings.name.length > MAXIMUM_NAME_LENGTH) {
      fields.push('name');
    }
  }
  if (settings.timezone !== undefined && !isKnownTimeZone(settings.timezone)) {
    fields.push('timezone');
  }
  if (settings.defaultLocale !== undefined && !isUiLocale(settings.defaultLocale)) {
    fields.push('default_locale');
  }
  return fields;
}

export function createSpacesService({ db, assets }: SpacesServiceOptions): SpacesService {
  /** Reads one space and its base asset. The caller has already entered its context. */
  async function readSpace(
    trx: Transaction<DatabaseSchema>,
    id: string,
  ): Promise<SpaceView | undefined> {
    const space = await trx
      .selectFrom('financial_spaces')
      .select([
        'id',
        'name',
        'timezone',
        'default_locale',
        'base_asset_id',
        'created_at',
        'updated_at',
        'version',
      ])
      .where('id', '=', id)
      .where('archived_at', 'is', null)
      .executeTakeFirst();
    if (space === undefined) {
      return undefined;
    }

    const baseAsset = await assets.readAsset(trx, {
      financialSpaceId: space.id,
      id: space.base_asset_id,
    });
    if (baseAsset === undefined) {
      // The composite foreign key makes this unreachable; a space cannot exist without
      // its own base asset. Reporting nothing is still safer than reporting a half space.
      return undefined;
    }

    return {
      id: space.id,
      name: space.name,
      timezone: space.timezone,
      defaultLocale: requireUiLocale(space.default_locale),
      baseAsset,
      createdAt: space.created_at,
      updatedAt: space.updated_at,
      version: space.version,
    };
  }

  /**
   * Whether this actor is a member of this space. The row-level policy already confines
   * every read to the space in context, and this is the ownership recheck that runs
   * beside it rather than instead of it.
   */
  async function isMember(
    trx: Transaction<DatabaseSchema>,
    userId: string,
    spaceId: string,
  ): Promise<boolean> {
    const membership = await trx
      .selectFrom('financial_space_members')
      .select('id')
      .where('financial_space_id', '=', spaceId)
      .where('user_id', '=', userId)
      .executeTakeFirst();
    return membership !== undefined;
  }

  return {
    isMember,
    readInContext: readSpace,

    async listForActor(userId, page) {
      return withTenantContext(db, { actorId: userId }, async (trx) => {
        let query = trx
          .selectFrom('financial_space_members')
          .select('financial_space_id')
          .where('user_id', '=', userId)
          .orderBy('financial_space_id')
          // One more than asked for, which is how the page knows whether another exists
          // without counting the whole collection.
          .limit(page.limit + 1);
        if (page.cursor !== undefined) {
          query = query.where('financial_space_id', '>', page.cursor);
        }
        const memberships = await query.execute();

        const wanted = memberships.slice(0, page.limit);
        const nextCursor =
          memberships.length > page.limit
            ? (wanted[wanted.length - 1]?.financial_space_id ?? null)
            : null;

        const spaces: SpaceView[] = [];
        for (const membership of wanted) {
          // The membership was found by actor; reading the space itself needs its own
          // context, which is what the policy on the root table compares against.
          await enterSpaceContext(trx, membership.financial_space_id);
          const space = await readSpace(trx, membership.financial_space_id);
          // An archived space keeps its membership but is not listed, so a page may hold
          // fewer spaces than memberships. The cursor still advances by membership, so
          // paging stays total.
          if (space !== undefined) {
            spaces.push(space);
          }
        }
        return { spaces, nextCursor };
      });
    },

    async create(command) {
      const name = command.name ?? 'Personal finances';
      const fields: SpaceField[] = [];
      if (name.trim().length === 0 || name.length > MAXIMUM_NAME_LENGTH) {
        fields.push('name');
      }
      if (!isKnownTimeZone(command.timezone)) {
        fields.push('timezone');
      }
      if (!isUiLocale(command.defaultLocale)) {
        fields.push('default_locale');
      }
      if (fields.length > 0) {
        return { ok: false, failure: { kind: 'validation_failed', fields } };
      }

      // The identity is chosen here so the unit of work can enter the space's own context
      // before writing the first row that belongs to it.
      const id = randomUUID();
      try {
        const space = await withTenantContext(
          db,
          { financialSpaceId: id, actorId: command.userId },
          async (trx) => {
            // Serialize provisioning for this account across every server replica.
            // Existing archived memberships remain valid historical records.
            await sql`SELECT pg_advisory_xact_lock(hashtextextended(${'space:' + command.userId}, 0))`.execute(
              trx,
            );
            const memberships = await trx
              .selectFrom('financial_space_members')
              .select('financial_space_id')
              .where('user_id', '=', command.userId)
              .execute();
            for (const member of memberships) {
              await enterSpaceContext(trx, member.financial_space_id);
              const active = await trx
                .selectFrom('financial_spaces')
                .select('id')
                .where('id', '=', member.financial_space_id)
                .where('archived_at', 'is', null)
                .executeTakeFirst();
              if (active) throw new SpaceRefused({ kind: 'space_exists' });
            }
            await enterSpaceContext(trx, id);
            const asset = await assets.createFiatAsset(trx, {
              financialSpaceId: id,
              code: command.baseAssetCode,
            });
            if (!asset.ok) {
              throw new SpaceRefused({
                kind: 'validation_failed',
                fields: ['base_asset.code'],
              });
            }

            const created = await trx
              .insertInto('financial_spaces')
              .values({
                id,
                name,
                base_asset_id: asset.asset.id,
                timezone: command.timezone,
                default_locale: command.defaultLocale,
              })
              .returning(['created_at', 'updated_at', 'version'])
              .executeTakeFirstOrThrow();

            await trx
              .insertInto('financial_space_members')
              .values({ financial_space_id: id, user_id: command.userId, role: 'owner' })
              .execute();

            await createDefaultCategoriesInContext(trx, id, command.userId, command.defaultLocale);
            if (spacePlanPolicy(trx)) await ensureSpacePlan(trx, id);

            return {
              id,
              name,
              timezone: command.timezone,
              defaultLocale: command.defaultLocale,
              baseAsset: asset.asset,
              createdAt: created.created_at,
              updatedAt: created.updated_at,
              version: created.version,
            };
          },
        );
        return { ok: true, space };
      } catch (error) {
        if (error instanceof SpaceRefused) {
          return { ok: false, failure: error.failure };
        }
        throw error;
      }
    },

    async readForActor(userId, spaceId) {
      return withTenantContext(db, { financialSpaceId: spaceId, actorId: userId }, async (trx) =>
        (await isMember(trx, userId, spaceId)) ? readSpace(trx, spaceId) : undefined,
      );
    },

    async updateSettings(command) {
      const fields = settingViolations(command);
      if (fields.length > 0) {
        return { ok: false, failure: { kind: 'validation_failed', fields } };
      }

      return withTenantContext(
        db,
        { financialSpaceId: command.spaceId, actorId: command.userId },
        async (trx) => {
          if (!(await isMember(trx, command.userId, command.spaceId))) {
            return { ok: false, failure: { kind: 'not_found' } };
          }

          const changes: {
            updated_at: Date;
            name?: string;
            timezone?: string;
            default_locale?: string;
            base_asset_id?: string;
            base_asset_kind?: 'fiat' | 'crypto';
          } = {
            updated_at: new Date(),
          };
          if (command.name !== undefined) {
            changes.name = command.name;
          }
          if (command.timezone !== undefined) {
            changes.timezone = command.timezone;
          }
          if (command.defaultLocale !== undefined) {
            changes.default_locale = command.defaultLocale;
          }

          if (command.baseAssetId !== undefined) {
            const asset = await assets.readAsset(trx, {
              financialSpaceId: command.spaceId,
              id: command.baseAssetId,
            });
            if (!asset || (asset.kind !== 'fiat' && !supportedNativeCrypto(asset)))
              return {
                ok: false,
                failure: { kind: 'validation_failed', fields: ['base_asset_id'] },
              };
            changes.base_asset_id = asset.id;
            changes.base_asset_kind = asset.kind;
          }

          // The version comparison is part of the writing statement, so two callers
          // holding the same version cannot both succeed.
          const written = await trx
            .updateTable('financial_spaces')
            .set(changes)
            .set({ version: sql<number>`${sql.ref('version')} + 1` })
            .where('id', '=', command.spaceId)
            .where('version', '=', command.expectedVersion)
            .where('archived_at', 'is', null)
            .returning('id')
            .executeTakeFirst();

          if (written !== undefined && command.baseAssetId !== undefined) {
            const reservation = await createMutationResults().reserve(
              trx,
              {
                actorId: command.userId,
                financialSpaceId: command.spaceId,
                operationId: 'updateSpaceSettings',
                idempotencyKeyHash: sha256(String(command.expectedVersion)),
                requestDigest: sha256(
                  JSON.stringify([
                    command.expectedVersion,
                    command.baseAssetId,
                    command.name,
                    command.timezone,
                    command.defaultLocale,
                  ]),
                ),
              },
              command.spaceId,
            );
            const reference = {
              financialSpaceId: command.spaceId,
              actorId: command.userId,
              targetId: command.spaceId,
              resourceId: command.spaceId,
              occurredAt: new Date(),
              correlationId: reservation.correlationId,
              authentication: { mechanism: 'owner_session' as const },
            };
            await createAuditWriter().append(trx, {
              ...reference,
              kind: 'space.reporting_currency_updated',
            });
            await createOutboxWriter().append(trx, { ...reference, kind: 'space.updated' });
          }
          const space = await readSpace(trx, command.spaceId);
          if (space === undefined) {
            return { ok: false, failure: { kind: 'not_found' } };
          }
          return written === undefined
            ? { ok: false, failure: { kind: 'precondition_failed' } }
            : { ok: true, space };
        },
      );
    },
  };
}

/** Promotion locks metadata before Ledger and recomputes resource bindings afterward. */
export async function lockSpaceMetadata(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
): Promise<void> {
  await trx
    .selectFrom('financial_spaces')
    .select('id')
    .where('id', '=', spaceId)
    .forUpdate()
    .executeTakeFirstOrThrow();
}
