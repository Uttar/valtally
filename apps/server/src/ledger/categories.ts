// tenancy-family: ledger
import {
  categoryAppearanceFields,
  categoryAppearanceDigest,
  categoryAppearanceChanges,
  type CategoryAppearance,
} from './category-appearance.js';
import {
  categoryPath,
  categoryDepth,
  categorySortPath,
  validateCategoryParent,
} from './category-tree.js';
import { acquireLedgerReadLock, acquireLedgerWriteLock } from './journal.js';
import { ConfigurationFailure } from '../commands/configuration.js';
import { randomUUID } from 'node:crypto';

import { sql, type Kysely, type Transaction } from 'kysely';

import type { SpacesService } from '../access/spaces.js';
import type { AuditWriter } from '../audit/service.js';
import {
  IdempotencyLockTimeout,
  sha256,
  type MutationIdentity,
  type MutationResults,
} from '../commands/results.js';
import type { DatabaseSchema } from '../database.js';
import { withTenantContext } from '../tenancy.js';
import type { AccountAuthentication } from './accounts.js';

export type CategoryDirection = 'expense' | 'income';

export interface CategoryView extends CategoryAppearance {
  readonly path?: string;
  readonly depth?: number;
  readonly has_children?: boolean;
  readonly parent_id?: string | null;
  readonly id: string;
  readonly name: string;
  readonly direction: CategoryDirection;
  readonly version: number;
  readonly archived?: boolean;
}

export interface CreateCategoryRequest extends CategoryAppearance {
  readonly parentId?: string | null;
  readonly actorId: string;
  readonly financialSpaceId: string;
  readonly idempotencyKey: string;
  readonly name: string;
  readonly direction: CategoryDirection;
}

export type CategoryFailure =
  | { readonly kind: 'not_found' }
  | {
      readonly kind: 'validation_failed';
      readonly fields: readonly (
        'name' | 'direction' | 'parent_id' | 'icon' | 'color' | 'sort_order'
      )[];
    }
  | { readonly kind: 'idempotency_conflict' }
  | { readonly kind: 'idempotency_in_progress' };

export type CreateCategoryOutcome =
  | { readonly ok: true; readonly result: CategoryView }
  | { readonly ok: false; readonly failure: CategoryFailure };

export interface CategoryPage {
  readonly categories: readonly CategoryView[];
  readonly nextCursor: string | null;
}

export interface CategoriesService {
  create(request: CreateCategoryRequest): Promise<CreateCategoryOutcome>;
  createInContext(
    trx: Transaction<DatabaseSchema>,
    request: CreateCategoryRequest,
    authentication: AccountAuthentication,
  ): Promise<CreateCategoryOutcome>;
  list(
    actorId: string,
    financialSpaceId: string,
    page: {
      readonly cursor?: string | undefined;
      readonly limit: number;
      readonly state?: 'active' | 'archived' | undefined;
      readonly direction?: CategoryDirection | undefined;
      readonly search?: string | undefined;
      readonly order?: 'id' | 'manual' | 'alphabetical' | undefined;
      readonly roots_only?: boolean | undefined;
      readonly parent_id?: string | undefined;
    },
  ): Promise<CategoryPage | undefined>;
  listInContext(
    trx: Transaction<DatabaseSchema>,
    actorId: string,
    financialSpaceId: string,
    page: {
      readonly cursor?: string | undefined;
      readonly limit: number;
      readonly state?: 'active' | 'archived' | undefined;
      readonly direction?: CategoryDirection | undefined;
      readonly search?: string | undefined;
      readonly order?: 'id' | 'manual' | 'alphabetical' | undefined;
      readonly roots_only?: boolean | undefined;
      readonly parent_id?: string | undefined;
    },
  ): Promise<CategoryPage | undefined>;
  readInContext(
    trx: Transaction<DatabaseSchema>,
    financialSpaceId: string,
    categoryId: string,
  ): Promise<CategoryView | undefined>;
}

export interface CategoriesServiceOptions {
  readonly db: Kysely<DatabaseSchema>;
  readonly spaces: Pick<SpacesService, 'isMember'>;
  readonly mutations: MutationResults;
  readonly audit: AuditWriter;
}

function categoryIdentity(request: CreateCategoryRequest): MutationIdentity {
  return {
    financialSpaceId: request.financialSpaceId,
    actorId: request.actorId,
    operationId: 'createCategory',
    idempotencyKeyHash: sha256(request.idempotencyKey),
    requestDigest: sha256(
      JSON.stringify([
        1,
        request.financialSpaceId,
        request.direction,
        request.name,
        ...(request.parentId ? [request.parentId] : []),
        ...categoryAppearanceDigest(request),
      ]),
    ),
  };
}

// The caller bounds the session plan and checks catalog read authority.
export async function readCategoryDirectionsInContext(
  trx: Transaction<DatabaseSchema>,
  financialSpaceId: string,
  ids: readonly string[],
) {
  if (!ids.length) return new Map<string, CategoryDirection>();
  const rows = await trx
    .selectFrom('categories')
    .select(['id', 'direction'])
    .where('financial_space_id', '=', financialSpaceId)
    .where('id', 'in', [...new Set(ids)])
    .execute();
  return new Map(rows.map((row) => [row.id, row.direction]));
}

export function createCategoriesService({
  db,
  spaces,
  mutations,
  audit,
}: CategoriesServiceOptions): CategoriesService {
  async function readInContext(
    trx: Transaction<DatabaseSchema>,
    financialSpaceId: string,
    categoryId: string,
  ): Promise<CategoryView | undefined> {
    const row = await trx
      .selectFrom('categories')
      .select([
        'id',
        'name',
        'direction',
        'version',
        'archived_at',
        'parent_id',
        'icon',
        'color',
        'sort_order',
      ])
      .select(categoryPath(financialSpaceId, 'categories.id').as('path'))
      .where('financial_space_id', '=', financialSpaceId)
      .where('id', '=', categoryId)
      .executeTakeFirst();
    return row === undefined
      ? undefined
      : {
          icon: row.icon,
          color: row.color,
          sort_order: row.sort_order,
          path: row.path,
          id: row.id,
          parent_id: row.parent_id,
          name: row.name,
          direction: row.direction,
          version: row.version,
          archived: row.archived_at !== null,
        };
  }

  async function createInContext(
    trx: Transaction<DatabaseSchema>,
    request: CreateCategoryRequest,
    authentication: AccountAuthentication,
  ): Promise<CreateCategoryOutcome> {
    try {
      if (!(await spaces.isMember(trx, request.actorId, request.financialSpaceId))) {
        return { ok: false, failure: { kind: 'not_found' } };
      }
      const identity = categoryIdentity(request);
      const existing = await mutations.find(trx, identity);
      if (existing.kind === 'conflict') {
        return { ok: false, failure: { kind: 'idempotency_conflict' } };
      }
      if (existing.kind === 'replay') {
        const result = await readInContext(trx, request.financialSpaceId, existing.resourceId);
        if (result === undefined) throw new Error('committed category result is incomplete');
        return { ok: true, result };
      }
      await mutations.acquireLock(trx, identity);
      const afterLock = await mutations.find(trx, identity);
      if (afterLock.kind !== 'absent') {
        if (afterLock.kind === 'conflict') {
          return { ok: false, failure: { kind: 'idempotency_conflict' } };
        }
        const result = await readInContext(trx, request.financialSpaceId, afterLock.resourceId);
        if (result === undefined) throw new Error('committed category result is incomplete');
        return { ok: true, result };
      }

      const fields: ('name' | 'direction' | 'parent_id' | 'icon' | 'color' | 'sort_order')[] =
        categoryAppearanceFields(request);
      if (request.name.trim().length === 0 || request.name.length > 80) fields.push('name');
      if (request.direction !== 'expense' && request.direction !== 'income') {
        fields.push('direction');
      }
      if (fields.length > 0) {
        return { ok: false, failure: { kind: 'validation_failed', fields } };
      }

      await acquireLedgerWriteLock(trx, request.financialSpaceId);
      try {
        await validateCategoryParent(
          trx,
          request.financialSpaceId,
          undefined,
          request.direction,
          request.parentId ?? null,
        );
      } catch (error) {
        if (error instanceof ConfigurationFailure)
          return { ok: false, failure: { kind: 'validation_failed', fields: ['parent_id'] } };
        throw error;
      }
      const id = randomUUID();
      const reservation = await mutations.reserve(trx, identity, id);
      const row = await trx
        .insertInto('categories')
        .values({
          id,
          financial_space_id: request.financialSpaceId,
          name: request.name,
          parent_id: request.parentId ?? null,
          direction: request.direction,
          ...categoryAppearanceChanges(request),
        })
        .returning([
          'id',
          'name',
          'direction',
          'version',
          'archived_at',
          'parent_id',
          'icon',
          'color',
          'sort_order',
        ])
        .executeTakeFirstOrThrow();
      await audit.append(trx, {
        kind: 'category.created',
        financialSpaceId: request.financialSpaceId,
        actorId: request.actorId,
        targetId: id,
        correlationId: reservation.correlationId,
        occurredAt: new Date(),
        authentication,
      });
      const result = await readInContext(trx, request.financialSpaceId, row.id);
      if (!result) throw new Error('created category is unavailable');
      return { ok: true, result };
    } catch (error) {
      if (error instanceof IdempotencyLockTimeout) {
        return { ok: false, failure: { kind: 'idempotency_in_progress' } };
      }
      throw error;
    }
  }

  async function listInContext(
    trx: Transaction<DatabaseSchema>,
    actorId: string,
    financialSpaceId: string,
    page: {
      readonly cursor?: string | undefined;
      readonly limit: number;
      readonly state?: 'active' | 'archived' | undefined;
      readonly direction?: CategoryDirection | undefined;
      readonly search?: string | undefined;
      readonly order?: 'id' | 'manual' | 'alphabetical' | undefined;
      readonly roots_only?: boolean | undefined;
      readonly parent_id?: string | undefined;
    },
  ): Promise<CategoryPage | undefined> {
    if (!(await spaces.isMember(trx, actorId, financialSpaceId))) return undefined;
    if (page.order === 'manual') await acquireLedgerReadLock(trx, financialSpaceId);
    let query = trx
      .selectFrom('categories')
      .select([
        'id',
        'name',
        'direction',
        'version',
        'archived_at',
        'parent_id',
        'icon',
        'color',
        'sort_order',
      ])
      .where('financial_space_id', '=', financialSpaceId)
      .limit(page.limit + 1);
    if (page.order === 'manual') {
      query = query.orderBy('sort_order').orderBy('id');
      if (page.cursor) {
        const boundary = await trx
          .selectFrom('categories')
          .select('sort_order')
          .where('financial_space_id', '=', financialSpaceId)
          .where('id', '=', page.cursor)
          .executeTakeFirst();
        if (!boundary) return undefined;
        query = query.where((eb) =>
          eb.or([
            eb('sort_order', '>', boundary.sort_order),
            eb.and([eb('sort_order', '=', boundary.sort_order), eb('id', '>', page.cursor!)]),
          ]),
        );
      }
    } else if (page.order === 'alphabetical') {
      const sortPath = categorySortPath(financialSpaceId, 'categories.id');
      query = query.orderBy(sortPath);
      if (page.cursor !== undefined)
        query = query.where(
          sortPath,
          '>',
          trx
            .selectFrom('categories as boundary')
            .select(categorySortPath(financialSpaceId, 'boundary.id').as('sort_path'))
            .where('boundary.financial_space_id', '=', financialSpaceId)
            .where('boundary.id', '=', page.cursor),
        );
    } else {
      query = query.orderBy('id');
      if (page.cursor !== undefined) query = query.where('id', '>', page.cursor);
    }
    if (page.state)
      query = query.where('archived_at', page.state === 'active' ? 'is' : 'is not', null);
    if (page.direction) query = query.where('direction', '=', page.direction);
    if (page.roots_only) query = query.where('parent_id', 'is', null);
    if (page.parent_id) query = query.where('parent_id', '=', page.parent_id);
    if (page.search)
      query = query.where(
        categoryPath(financialSpaceId, 'categories.id'),
        'ilike',
        `%${page.search.replace(/[\\%_]/g, '\\$&')}%`,
      );
    const rows = await query
      .select([
        categoryPath(financialSpaceId, 'categories.id').as('path'),
        categoryDepth(financialSpaceId, 'categories.id').as('depth'),
        sql<boolean>`EXISTS (SELECT 1 FROM categories child
        WHERE child.financial_space_id = ${financialSpaceId} AND child.parent_id = categories.id
        AND child.archived_at IS NULL)`.as('has_children'),
      ])
      .execute();
    const categories = rows
      .slice(0, page.limit)
      .map(({ archived_at, ...row }) => ({ ...row, archived: archived_at !== null }));
    return {
      categories,
      nextCursor: rows.length > page.limit ? (categories[categories.length - 1]?.id ?? null) : null,
    };
  }

  return {
    async create(request) {
      return withTenantContext(
        db,
        { actorId: request.actorId, financialSpaceId: request.financialSpaceId },
        (trx) => createInContext(trx, request, { mechanism: 'owner_session' }),
      );
    },
    createInContext,
    async list(actorId, financialSpaceId, page) {
      return withTenantContext(db, { actorId, financialSpaceId }, (trx) =>
        listInContext(trx, actorId, financialSpaceId, page),
      );
    },
    listInContext,
    readInContext,
  };
}
