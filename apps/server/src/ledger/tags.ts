import { validFieldSelections, type FieldSelection } from './transaction-fields.js';
import { boundedJsonPage } from '../pagination.js';
import { randomUUID } from 'node:crypto';
// tenancy-family: ledger
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
export async function readTagInContext(
  trx: Transaction<DatabaseSchema>,
  financialSpaceId: string,
  id: string,
) {
  return trx
    .selectFrom('tags')
    .select(['id', 'name'])
    .where('financial_space_id', '=', financialSpaceId)
    .where('id', '=', id)
    .executeTakeFirst();
}

/** Bound manual metadata before preview; imported historical names remain unchanged. */
export function metadataFields(command: {
  readonly merchant?: string | null;
  readonly comment?: string;
  readonly tags?: readonly string[];
  readonly participantId?: string | null;
  readonly customFields?: readonly FieldSelection[];
  readonly tagIds?: readonly string[];
}): ('merchant' | 'comment' | 'tags' | 'tag_ids' | 'custom_fields' | 'participant_id')[] {
  const fields: (
    'merchant' | 'comment' | 'tags' | 'tag_ids' | 'custom_fields' | 'participant_id'
  )[] = [];
  if (
    command.participantId != null &&
    (typeof command.participantId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        command.participantId,
      ))
  )
    fields.push('participant_id');
  if (command.customFields !== undefined && !validFieldSelections(command.customFields))
    fields.push('custom_fields');
  const validText = (text: string) => !text.includes('\u0000') && !/[\p{Cs}]/u.test(text);
  if (
    command.merchant != null &&
    (typeof command.merchant !== 'string' ||
      command.merchant.length > 2000 ||
      !validText(command.merchant))
  )
    fields.push('merchant');
  if (
    command.comment !== undefined &&
    (typeof command.comment !== 'string' ||
      command.comment.length > 2000 ||
      !validText(command.comment))
  )
    fields.push('comment');
  if (
    command.tags !== undefined &&
    (!Array.isArray(command.tags) ||
      command.tags.length > 16 ||
      new Set(command.tags).size !== command.tags.length ||
      command.tags.some(
        (tag) =>
          typeof tag !== 'string' || tag.trim().length === 0 || tag.length > 80 || !validText(tag),
      ))
  )
    fields.push('tags');
  if (
    command.tagIds !== undefined &&
    (!Array.isArray(command.tagIds) ||
      command.tagIds.length > 16 ||
      new Set(command.tagIds).size !== command.tagIds.length ||
      command.tagIds.some(
        (id) =>
          typeof id !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id),
      ))
  )
    fields.push('tag_ids');
  if ((command.tags?.length ?? 0) + (command.tagIds?.length ?? 0) > 16 && !fields.includes('tags'))
    fields.push('tags');
  return fields;
}

async function hasArchivedOnlyTagNames(
  trx: Transaction<DatabaseSchema>,
  financialSpaceId: string,
  names: readonly string[],
) {
  const row = await trx
    .selectFrom('tags')
    .select('name')
    .where('financial_space_id', '=', financialSpaceId)
    .where('name', 'in', names)
    .groupBy('name')
    .having((eb) => eb.fn.countAll<number>().filterWhere('archived_at', 'is', null), '=', 0)
    .executeTakeFirst();
  return row !== undefined;
}

/** Check selected identities under the same space context as the financial preview. */
export async function validateTagSelectionInContext(
  trx: Transaction<DatabaseSchema>,
  financialSpaceId: string,
  ids: readonly string[],
  names: readonly string[],
  allowedArchivedIds: readonly string[] = [],
  allowArchivedNames = false,
): Promise<'not_found' | 'too_large' | undefined> {
  if (
    names.length &&
    !allowArchivedNames &&
    (await hasArchivedOnlyTagNames(trx, financialSpaceId, names))
  )
    return 'not_found';
  if (ids.length === 0) return undefined;
  const tags = await trx
    .selectFrom('tags')
    .select(['id', 'name', 'archived_at'])
    .where('financial_space_id', '=', financialSpaceId)
    .where('id', 'in', ids)
    .execute();
  if (
    tags.length !== ids.length ||
    tags.some((tag) => tag.archived_at !== null && !allowedArchivedIds.includes(tag.id))
  )
    return 'not_found';
  // Retain complete names while reserving space for the bounded journal envelope.
  if (Buffer.byteLength(JSON.stringify([...tags.map((tag) => tag.name), ...names])) > 800000)
    return 'too_large';
  return undefined;
}

/** Called only under the ledger write lock, in the journal producer transaction. */
export async function writeRevisionTags(
  trx: Transaction<DatabaseSchema>,
  financialSpaceId: string,
  revisionId: string,
  names: readonly string[],
  existingIds: readonly string[] = [],
): Promise<void> {
  const ids = new Set(existingIds);
  for (const name of names) {
    let tag = await trx
      .selectFrom('tags')
      .select('id')
      .where('financial_space_id', '=', financialSpaceId)
      .where('name', '=', name)
      .where('archived_at', 'is', null)
      .orderBy('id')
      .executeTakeFirst();
    tag ??= await trx
      .insertInto('tags')
      .values({ id: randomUUID(), financial_space_id: financialSpaceId, name })
      .returning('id')
      .executeTakeFirstOrThrow();
    ids.add(tag.id);
  }
  for (const id of ids) {
    await trx
      .insertInto('journal_revision_tags')
      .values({ financial_space_id: financialSpaceId, revision_id: revisionId, tag_id: id })
      .execute();
  }
}

export async function listTagsInContext(
  trx: Transaction<DatabaseSchema>,
  financialSpaceId: string,
  page: {
    readonly limit: number;
    readonly cursor?: string | undefined;
    readonly state?: 'active' | 'archived' | undefined;
    readonly search?: string | undefined;
  },
) {
  const rows = await trx
    .selectFrom('tags')
    .select(['id', 'name', 'version', 'archived_at'])
    .where('financial_space_id', '=', financialSpaceId)
    .$if(page.state !== undefined, (query) =>
      query.where('archived_at', page.state === 'active' ? 'is' : 'is not', null),
    )
    .$if(page.search !== undefined, (query) =>
      query.where('name', 'ilike', `%${page.search!.replace(/[\\%_]/g, '\\$&')}%`),
    )
    .$if(page.cursor !== undefined, (query) => query.where('id', '>', page.cursor!))
    .orderBy('id')
    .limit(page.limit + 1)
    .execute();
  const tags = boundedJsonPage(
    rows
      .slice(0, page.limit)
      .map(({ archived_at, ...row }) => ({ ...row, archived: archived_at !== null })),
    900000,
  );
  return { tags, next_cursor: rows.length > tags.length ? (tags.at(-1)?.id ?? null) : null };
}
