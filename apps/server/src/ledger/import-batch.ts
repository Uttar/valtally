import { journalChangeReferences } from './events.js';
import { currentPostedRevisions } from './current-revisions.js';
import { isEffectiveDate } from './effective-date.js';
import { writeJournalDrafts, type JournalDraft } from './writer.js';
// tenancy-family: ledger
import { randomUUID } from 'node:crypto';
import { sql, type Insertable, type Selectable, type Transaction } from 'kysely';
import type { SpacesService } from '../access/spaces.js';
import type { AssetIdentity, AssetsService } from '../assets/service.js';
import { appendAuditBatch } from '../audit/service.js';
import { requireImportReservation } from '../commands/results.js';
import type { DatabaseSchema } from '../database.js';
import { appendImportJournalEvents } from '../events/outbox.js';
import type { AccountAuthentication } from './accounts.js';
import { acquireLedgerWriteLock, allocateLedgerVersions, readLedgerClock } from './journal.js';
import {
  openingPostingQuantities,
  parseCanonicalQuantity,
  transactionPostingQuantities,
} from './opening-amount.js';
import { exactExecutionRatio, transferPostingQuantities } from './transfers.js';
import { metadataFields, validateTagSelectionInContext, writeRevisionTags } from './tags.js';

type EntryBase = {
  readonly merchant?: string | null;
  readonly comment?: string;
  readonly accountId: string;
  readonly accountVersion: number;
  readonly assetId: string;
  readonly quantity: string;
  readonly effectiveDate: string;
  readonly tagId?: string;
  readonly tagIds?: readonly string[];
  readonly tagNames?: readonly string[];
};
export type ImportLedgerEntry = EntryBase &
  (
    | { readonly kind: 'opening' }
    | {
        readonly kind: 'expense' | 'income';
        readonly categoryId: string;
        readonly categoryVersion: number;
      }
    | {
        readonly kind: 'transfer';
        readonly destinationAccountId: string;
        readonly destinationAccountVersion: number;
        readonly destinationAssetId: string;
        readonly destinationQuantity: string;
      }
  );
export interface ImportLedgerContext {
  readonly actorId: string;
  readonly financialSpaceId: string;
  readonly correlationId: string;
  readonly planDigest: string;
  readonly expectedLedgerVersion: string;
  readonly authentication: AccountAuthentication;
}
export class ImportLedgerError extends Error {
  constructor(readonly code: 'validation_failed' | 'precondition_failed' | 'opening_exists') {
    super(code);
    this.name = 'ImportLedgerError';
  }
}
function invalid(): never {
  throw new ImportLedgerError('validation_failed');
}

export function importEntryTagIds(
  entry: Pick<ImportLedgerEntry, 'tagId' | 'tagIds' | 'tagNames'>,
): string[] {
  const ids = [
    ...new Set([...(entry.tagId === undefined ? [] : [entry.tagId]), ...(entry.tagIds ?? [])]),
  ];
  if (
    ids.length + (entry.tagNames?.length ?? 0) > 16 ||
    metadataFields({ tags: entry.tagNames ?? [] }).length
  )
    invalid();
  return ids;
}

export function prepareImportLedger(
  entries: readonly ImportLedgerEntry[],
  users: ReadonlyMap<
    string,
    Pick<Selectable<DatabaseSchema['accounts']>, 'id' | 'version' | 'asset_id' | 'accounting_role'>
  >,
  assets: ReadonlyMap<string, AssetIdentity>,
  categories: ReadonlyMap<
    string,
    Pick<Selectable<DatabaseSchema['categories']>, 'id' | 'version' | 'direction'>
  >,
  existingOpeningIds: readonly (string | null)[],
  localDate: string,
) {
  const openingAccounts = new Set(existingOpeningIds);
  const systems = new Map<
    string,
    {
      id: string;
      assetId: string;
      purpose: 'opening_equity' | 'trading' | 'category';
      role: 'equity' | 'expense' | 'income';
      categoryId?: string;
    }
  >();
  function system(
    assetId: string,
    purpose: 'opening_equity' | 'trading' | 'category',
    role: 'equity' | 'expense' | 'income',
    categoryId?: string,
  ): string {
    const key = `${purpose}/${assetId}/${categoryId ?? ''}`;
    let item = systems.get(key);
    if (item === undefined) {
      item = {
        id: randomUUID(),
        assetId,
        purpose,
        role,
        ...(categoryId === undefined ? {} : { categoryId }),
      };
      systems.set(key, item);
    }
    return key;
  }
  type Leg = { account: string; system: boolean; assetId: string; quantity: bigint; user: boolean };
  const prepared = entries.map((entry, index) => {
    if (
      entry.merchant != null &&
      (typeof entry.merchant !== 'string' ||
        entry.merchant.length > 2000 ||
        entry.merchant.includes('\u0000') ||
        /[\p{Cs}]/u.test(entry.merchant))
    )
      invalid();
    if (
      entry.comment !== undefined &&
      (typeof entry.comment !== 'string' ||
        Buffer.byteLength(entry.comment) > 49152 ||
        entry.comment.includes('\u0000') ||
        /[\p{Cs}]/u.test(entry.comment))
    )
      invalid();
    const account = users.get(entry.accountId);
    if (
      account === undefined ||
      account.version !== entry.accountVersion ||
      account.asset_id !== entry.assetId ||
      (account.accounting_role !== 'asset' && account.accounting_role !== 'liability')
    )
      invalid();
    const asset = assets.get(entry.assetId);
    if (asset === undefined || typeof entry.quantity !== 'string' || entry.quantity.length > 110)
      invalid();
    const parsed = parseCanonicalQuantity(entry.quantity, asset.decimalPlaces);
    if (!parsed.ok || parsed.atoms === 0n || (entry.kind !== 'opening' && parsed.atoms < 0n))
      invalid();
    if (!isEffectiveDate(entry.effectiveDate) || entry.effectiveDate > localDate) invalid();
    const legs: Leg[] = [];
    let execution: Partial<Insertable<DatabaseSchema['journal_entry_revisions']>> = {};
    if (entry.kind === 'opening') {
      if (openingAccounts.has(entry.accountId)) throw new ImportLedgerError('opening_exists');
      openingAccounts.add(entry.accountId);
      const amounts = openingPostingQuantities(account.accounting_role, parsed.atoms);
      legs.push(
        {
          account: entry.accountId,
          system: false,
          assetId: asset.id,
          quantity: amounts.user,
          user: true,
        },
        {
          account: system(asset.id, 'opening_equity', 'equity'),
          system: true,
          assetId: asset.id,
          quantity: amounts.equity,
          user: false,
        },
      );
    } else if (entry.kind === 'expense' || entry.kind === 'income') {
      const category = categories.get(entry.categoryId);
      if (
        category === undefined ||
        category.direction !== entry.kind ||
        category.version !== entry.categoryVersion
      )
        invalid();
      const amounts = transactionPostingQuantities(entry.kind, parsed.atoms);
      legs.push(
        {
          account: entry.accountId,
          system: false,
          assetId: asset.id,
          quantity: amounts.user,
          user: true,
        },
        {
          account: system(asset.id, 'category', entry.kind, category.id),
          system: true,
          assetId: asset.id,
          quantity: amounts.category,
          user: false,
        },
      );
    } else if (entry.kind === 'transfer') {
      const destination = users.get(entry.destinationAccountId);
      const destinationAsset = assets.get(entry.destinationAssetId);
      if (
        destination === undefined ||
        destinationAsset === undefined ||
        destination.id === account.id ||
        destination.version !== entry.destinationAccountVersion ||
        destination.asset_id !== destinationAsset.id ||
        typeof entry.destinationQuantity !== 'string' ||
        entry.destinationQuantity.length > 110
      )
        invalid();
      const to = parseCanonicalQuantity(entry.destinationQuantity, destinationAsset.decimalPlaces);
      if (!to.ok || to.atoms <= 0n) invalid();
      const sameAsset = asset.id === destinationAsset.id;
      if (sameAsset && parsed.atoms !== to.atoms) invalid();
      for (const leg of transferPostingQuantities(parsed.atoms, to.atoms, sameAsset)) {
        const sourceSide = leg.leg === 'source' || leg.leg === 'source_trading';
        const user = leg.leg === 'source' || leg.leg === 'destination';
        const legAsset = sourceSide ? asset.id : destinationAsset.id;
        legs.push({
          account: user
            ? sourceSide
              ? account.id
              : destination.id
            : system(legAsset, 'trading', 'equity'),
          system: !user,
          assetId: legAsset,
          quantity: leg.quantity,
          user,
        });
      }
      if (!sameAsset) {
        const ratio = exactExecutionRatio(
          parsed.atoms,
          asset.decimalPlaces,
          to.atoms,
          destinationAsset.decimalPlaces,
        );
        execution = {
          execution_source_asset_id: asset.id,
          execution_source_quantity: String(parsed.atoms),
          execution_destination_asset_id: destinationAsset.id,
          execution_destination_quantity: String(to.atoms),
          execution_rate_numerator: String(ratio.numerator),
          execution_rate_denominator: String(ratio.denominator),
        };
      }
    } else invalid();
    return { entry, index, legs, execution, id: randomUUID(), revisionId: randomUUID() };
  });
  return { prepared, systems };
}

/** No HTTP route calls this. Only a reserved, version-bound import application may use it. */
export async function applyImportLedger(
  trx: Transaction<DatabaseSchema>,
  context: ImportLedgerContext,
  entries: readonly ImportLedgerEntry[],
  owners: { readonly spaces: SpacesService; readonly assets: AssetsService },
): Promise<readonly { readonly journalEntryId: string; readonly revisionId: string }[]> {
  const spaceId = context.financialSpaceId;
  await requireImportReservation(trx, context);
  if (!(await owners.spaces.isMember(trx, context.actorId, spaceId))) invalid();
  if (entries.length < 1 || entries.length > 100000) invalid();
  await acquireLedgerWriteLock(trx, spaceId);
  const version = await trx
    .selectFrom('ledger_versions')
    .select('version')
    .where('financial_space_id', '=', spaceId)
    .executeTakeFirst();
  if ((version?.version ?? '0') !== context.expectedLedgerVersion)
    throw new ImportLedgerError('precondition_failed');
  const space = await owners.spaces.readInContext(trx, spaceId);
  if (space === undefined) invalid();
  const clock = await readLedgerClock(trx, space.timezone);
  const userIds = [
    ...new Set(
      entries.flatMap((entry) =>
        entry.kind === 'transfer'
          ? [entry.accountId, entry.destinationAccountId]
          : [entry.accountId],
      ),
    ),
  ];
  const userRows = await trx
    .selectFrom('accounts')
    .where('deleted_at', 'is', null)
    .selectAll()
    .where('financial_space_id', '=', spaceId)
    .where('visibility', '=', 'user')
    .where('id', 'in', userIds)
    .execute();
  const users = new Map(userRows.map((row) => [row.id, row]));
  const assetIds = [...new Set(userRows.map((row) => row.asset_id))];
  const assets = await owners.assets.readAssets(trx, spaceId, assetIds);
  if (assetIds.some((id) => !assets.has(id))) invalid();
  const categoryIds = [
    ...new Set(
      entries.flatMap((entry) =>
        entry.kind === 'expense' || entry.kind === 'income' ? [entry.categoryId] : [],
      ),
    ),
  ];
  const categories = new Map(
    (categoryIds.length === 0
      ? []
      : await trx
          .selectFrom('categories')
          .selectAll()
          .where('financial_space_id', '=', spaceId)
          .where('id', 'in', categoryIds)
          .execute()
    ).map((row) => [row.id, row]),
  );
  const tagIds = [...new Set(entries.flatMap(importEntryTagIds))];
  const selectedTagIds = new Set(
    entries.flatMap((entry) => (entry.tagIds ?? []).map((id) => id.toLowerCase())),
  );
  const tags =
    tagIds.length === 0
      ? []
      : await trx
          .selectFrom('tags')
          .select(['id', 'archived_at'])
          .where('financial_space_id', '=', spaceId)
          .where('id', 'in', tagIds)
          .execute();
  if (
    tags.length !== tagIds.length ||
    tags.some((tag) => selectedTagIds.has(tag.id) && tag.archived_at !== null)
  )
    invalid();
  for (const entry of entries) {
    if (
      entry.tagNames?.length &&
      (await validateTagSelectionInContext(
        trx,
        spaceId,
        importEntryTagIds(entry),
        entry.tagNames,
        entry.tagId === undefined ? [] : [entry.tagId],
      ))
    )
      invalid();
  }
  const existingOpenings = await trx
    .selectFrom('journal_entries')
    .select('opening_account_id')
    .where('financial_space_id', '=', spaceId)
    .where('entry_kind', '=', 'opening')
    .where('opening_account_id', 'in', userIds)
    .execute();
  const { prepared, systems } = prepareImportLedger(
    entries,
    users,
    assets,
    categories,
    existingOpenings.map((row) => row.opening_account_id),
    clock.localDate,
  );
  // Resolve existing system identities before creating just the missing topology.
  async function readSystemAccounts() {
    return trx
      .selectFrom('accounts')
      .where('deleted_at', 'is', null)
      .select(['id', 'asset_id', 'system_purpose'])
      .where('financial_space_id', '=', spaceId)
      .where('visibility', '=', 'system')
      .where('asset_id', 'in', assetIds)
      .execute();
  }
  const systemRows = await readSystemAccounts();
  const backings =
    categoryIds.length === 0
      ? []
      : await trx
          .selectFrom('category_backing_accounts')
          .select(['account_id', 'category_id', 'asset_id'])
          .where('financial_space_id', '=', spaceId)
          .where('category_id', 'in', categoryIds)
          .execute();
  const existing = new Map(
    systemRows
      .filter((row) => row.system_purpose !== 'category')
      .map((row) => [`${row.system_purpose ?? ''}/${row.asset_id}/`, row.id]),
  );
  for (const row of backings)
    existing.set(`category/${row.asset_id}/${row.category_id}`, row.account_id);
  const missing = [...systems.entries()]
    .filter(([key, item]) => {
      const id = existing.get(key);
      if (id !== undefined) {
        item.id = id;
        return false;
      }
      return true;
    })
    .map(([, item]) => item);
  for (let offset = 0; offset < missing.length; offset += 1000) {
    const rows = missing.slice(offset, offset + 1000);
    await trx
      .insertInto('accounts')
      .values(
        rows.map((row) => ({
          id: row.id,
          financial_space_id: spaceId,
          name:
            row.purpose === 'category'
              ? 'Category backing'
              : row.purpose === 'trading'
                ? 'Trading'
                : 'Opening equity',
          account_type: 'system' as const,
          accounting_role: row.role,
          asset_policy: 'single_asset' as const,
          asset_id: row.assetId,
          visibility: 'system' as const,
          system_purpose: row.purpose,
        })),
      )
      .execute();
    const categoryRows = rows.flatMap((row) =>
      row.categoryId === undefined || row.role === 'equity'
        ? []
        : [
            {
              financial_space_id: spaceId,
              category_id: row.categoryId,
              category_direction: row.role,
              asset_id: row.assetId,
              account_id: row.id,
            },
          ],
    );
    if (categoryRows.length > 0)
      await trx.insertInto('category_backing_accounts').values(categoryRows).execute();
    const tradingRows = rows
      .filter((row) => row.purpose === 'trading')
      .map((row) => ({ financial_space_id: spaceId, asset_id: row.assetId, account_id: row.id }));
    if (tradingRows.length > 0)
      await trx.insertInto('trading_accounts').values(tradingRows).execute();
  }
  await allocateLedgerVersions(trx, spaceId, clock.now, entries.length);
  prepared.sort(
    (a, b) =>
      a.entry.effectiveDate.localeCompare(b.entry.effectiveDate) ||
      Number(b.entry.kind === 'opening') - Number(a.entry.kind === 'opening') ||
      a.index - b.index,
  );
  const batchSize = 1000;
  // A pooled session can retain a tiny-journal plan that scans an entire space
  // through the wrong index prefix. Replan once before the large batch: the
  // snapshot guards then see a complete group of entries/revisions, and deferred
  // guards see the complete import. PLANS preserves tenant settings, locks and
  // the surrounding transaction; it does not have DISCARD ALL's reset semantics.
  if (prepared.length >= batchSize) await sql`DISCARD PLANS`.execute(trx);
  for (let offset = 0; offset < prepared.length; offset += batchSize) {
    const group = prepared.slice(offset, offset + batchSize);
    const drafts: JournalDraft[] = group.map((item, index) => {
      const { entry, id, revisionId } = item;
      return {
        entry: {
          id,
          financial_space_id: spaceId,
          origin: 'import' as const,
          entry_kind: entry.kind,
          opening_account_id: entry.kind === 'opening' ? entry.accountId : null,
          current_revision_id: revisionId,
          created_at: clock.now,
        },
        revision: {
          entry_kind: item.entry.kind,
          opening_account_id: item.entry.kind === 'opening' ? item.entry.accountId : null,
          transaction_category_id:
            item.entry.kind === 'expense' || item.entry.kind === 'income'
              ? item.entry.categoryId
              : null,
          transfer_source_account_id: item.entry.kind === 'transfer' ? item.entry.accountId : null,
          transfer_destination_account_id:
            item.entry.kind === 'transfer' ? item.entry.destinationAccountId : null,
          ...item.execution,
          merchant: item.entry.merchant ?? null,
          comment: item.entry.comment ?? null,
          id: item.revisionId,
          financial_space_id: spaceId,
          journal_entry_id: item.id,
          revision_number: 1 as const,
          operation: 'create' as const,
          state: 'posted' as const,
          effective_date: item.entry.effectiveDate,
          timezone: space.timezone,
          actor_id: context.actorId,
          correlation_id: context.correlationId,
          committed_at: clock.now,
          ledger_version: String(
            BigInt(context.expectedLedgerVersion) + BigInt(offset + index + 1),
          ),
        },
        postings: item.legs.map((leg, index) => {
          const accountId = leg.system ? systems.get(leg.account)?.id : leg.account;
          if (accountId === undefined) invalid();
          return {
            financial_space_id: spaceId,
            journal_entry_id: item.id,
            revision_id: item.revisionId,
            posting_index: index,
            account_id: accountId,
            asset_id: leg.assetId,
            quantity: String(leg.quantity),
            reconciliation_line_id: leg.user ? randomUUID() : null,
          };
        }),
      };
    });
    await writeJournalDrafts(trx, spaceId, drafts);
  }
  // Let the tag foreign key plan against the complete revision set. Planning
  // its first lookup against a small initial group can cache a space-prefix
  // scan that grows quadratically across the rest of the import.
  for (let offset = 0; offset < prepared.length; offset += batchSize) {
    const group = prepared.slice(offset, offset + batchSize);
    const tagged = group
      .filter((item) => !item.entry.tagNames?.length)
      .flatMap((item) =>
        importEntryTagIds(item.entry).map((tagId) => ({
          financial_space_id: spaceId,
          revision_id: item.revisionId,
          tag_id: tagId,
        })),
      );
    if (tagged.length > 0) await trx.insertInto('journal_revision_tags').values(tagged).execute();
    for (const item of group) {
      if (item.entry.tagNames?.length)
        await writeRevisionTags(
          trx,
          spaceId,
          item.revisionId,
          item.entry.tagNames,
          importEntryTagIds(item.entry),
        );
    }
  }
  const references = prepared.map((item) =>
    journalChangeReferences(
      {
        operation: 'create',
        financial_space_id: spaceId,
        actor_id: context.actorId,
        journal_entry_id: item.id,
        correlation_id: context.correlationId,
        committed_at: clock.now,
      },
      context.authentication,
    ),
  );
  await appendAuditBatch(
    trx,
    references.map((reference) => reference.audit),
  );
  await appendImportJournalEvents(
    trx,
    references.map((reference) => reference.event),
  );

  return prepared
    .sort((a, b) => a.index - b.index)
    .map((item) => ({ journalEntryId: item.id, revisionId: item.revisionId }));
}

export async function createImportTags(
  trx: Transaction<DatabaseSchema>,
  context: ImportLedgerContext,
  names: readonly string[],
): Promise<readonly string[]> {
  await requireImportReservation(trx, context);
  if (
    names.length > 10000 ||
    new Set(names).size !== names.length ||
    names.some(
      (name) =>
        typeof name !== 'string' ||
        Buffer.byteLength(name) < 1 ||
        [...name].length > 160 ||
        name.trim().length === 0 ||
        name.includes('\u0000') ||
        /[\p{Cs}]/u.test(name),
    )
  )
    invalid();
  const rows = names.map((name) => ({
    id: randomUUID(),
    financial_space_id: context.financialSpaceId,
    name,
  }));
  for (let offset = 0; offset < rows.length; offset += 1000) {
    await trx
      .insertInto('tags')
      .values(rows.slice(offset, offset + 1000))
      .execute();
  }
  await appendAuditBatch(
    trx,
    rows.map((row) => ({
      kind: 'tag.created',
      financialSpaceId: context.financialSpaceId,
      actorId: context.actorId,
      targetId: row.id,
      correlationId: context.correlationId,
      occurredAt: new Date(),
      authentication: context.authentication,
    })),
  );
  return rows.map((row) => row.id);
}

/** Read-only snapshot used by the import preview under the shared Ledger lock. */
export async function readImportLedgerState(trx: Transaction<DatabaseSchema>, spaceId: string) {
  const version = await trx
    .selectFrom('ledger_versions')
    .select('version')
    .where('financial_space_id', '=', spaceId)
    .executeTakeFirst();
  const openings = await trx
    .selectFrom('journal_entries')
    .select('opening_account_id')
    .where('financial_space_id', '=', spaceId)
    .where('entry_kind', '=', 'opening')
    .execute();
  return {
    ledgerVersion: version?.version ?? '0',
    openings: openings.map((row) => row.opening_account_id),
  };
}

/** Exact candidates are evidence for an explicit decision, never automatic deduplication. */
export async function bankHistoryMatches(
  trx: Transaction<DatabaseSchema>,
  spaceId: string,
  account: { id: string; assetId: string; decimalPlaces: number },
  rows: readonly {
    id: string;
    date: string | null;
    amount: string;
    direction: 'expense' | 'income';
  }[],
  query: {
    rowId?: string;
    offset?: number;
    target?: { journalEntryId: string; revisionId: string };
  } = {},
) {
  const possible = new Map<
    string,
    {
      matches: {
        journal_entry_id: string;
        revision_id: string;
        kind: string;
        comment: string | null;
      }[];
      next_matches_offset: number | null;
    }
  >();
  const requested = new Map<string, { date: string; quantity: string; offset: number }>();
  for (const row of rows) {
    const quantity = parseCanonicalQuantity(row.amount, account.decimalPlaces);
    if (!quantity.ok || quantity.atoms <= 0n || row.date === null) continue;
    const offset = row.id === query.rowId ? (query.offset ?? 0) : 0;
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('invalid_bank_match_offset');
    requested.set(row.id, {
      date: row.date,
      quantity: String(row.direction === 'expense' ? -quantity.atoms : quantity.atoms),
      offset,
    });
  }
  // Repeated source rows with the same date/amount/page share candidate work;
  // each result still owns its own array and needs an explicit user decision.
  const groups = new Map<
    string,
    { group_id: number; date: string; quantity: string; offset: number; rowIds: string[] }
  >();
  for (const [id, row] of requested) {
    const key = JSON.stringify([row.date, row.quantity, row.offset]);
    let group = groups.get(key);
    if (!group) {
      group = { ...row, group_id: groups.size, rowIds: [] };
      groups.set(key, group);
    }
    group.rowIds.push(id);
    possible.set(id, { matches: [], next_matches_offset: null });
  }
  const all = [...groups.values()];
  for (let start = 0; start < all.length; start += 1000) {
    const chunk = all.slice(start, start + 1000);
    const revisions = currentPostedRevisions(trx, spaceId)
      .where('current_revision.effective_date', 'in', [...new Set(chunk.map((g) => g.date))])
      .where('current_revision.entry_kind', 'in', ['expense', 'income', 'transfer'])
      .select('current_revision.comment')
      .$if(query.target !== undefined, (q) =>
        q
          .where('current_revision.journal_entry_id', '=', query.target!.journalEntryId)
          .where('current_revision.id', '=', query.target!.revisionId),
      );
    const candidates = trx
      .with(
        (cte) => cte('match_revisions').materialized(),
        () => revisions,
      )
      .selectFrom('postings as p')
      .innerJoin('match_revisions as r', 'r.id', 'p.revision_id')
      .where('p.financial_space_id', '=', spaceId)
      .where('p.account_id', '=', account.id)
      .where('p.asset_id', '=', account.assetId)
      .select([
        'r.journal_entry_id',
        'r.id as revision_id',
        'r.entry_kind as kind',
        'r.effective_date',
      ])
      .select(sql<string | null>`left(r.comment, 160)`.as('comment'))
      .select((eb) => eb.fn.sum<string>('p.quantity').as('atoms'))
      .groupBy(['r.journal_entry_id', 'r.id', 'r.entry_kind', 'r.comment', 'r.effective_date'])
      .having((eb) => eb.fn.sum<string>('p.quantity'), 'in', [
        ...new Set(chunk.map((g) => g.quantity)),
      ]);
    const maximumRank = String(BigInt(Math.max(...chunk.map((g) => g.offset))) + 11n);
    const matches = await trx
      .with('match_requests', (db) =>
        db.selectNoFrom(
          sql<{
            group_id: number;
            date: string;
            quantity: string;
            offset: number;
          }>`jsonb_array_elements(${JSON.stringify(chunk.map((group) => ({ group_id: group.group_id, date: group.date, quantity: group.quantity, offset: group.offset })))}::jsonb)`.as(
            'request',
          ),
        ),
      )
      .with(
        (cte) => cte('match_candidates').materialized(),
        () => candidates,
      )
      .with('ranked_candidates', (db) =>
        db
          .selectFrom('match_candidates')
          .selectAll()
          .select(
            sql<string>`row_number() OVER (PARTITION BY effective_date, atoms ORDER BY journal_entry_id)`.as(
              'match_rank',
            ),
          ),
      )
      .selectFrom('ranked_candidates as candidate')
      .innerJoin('match_requests as input', (j) =>
        j
          .on('candidate.effective_date', '=', sql<string>`(input.request->>'date')::date`)
          .on('candidate.atoms', '=', sql<string>`(input.request->>'quantity')::numeric`),
      )
      .where('candidate.match_rank', '<=', maximumRank)
      .where(
        sql<boolean>`candidate.match_rank > (input.request->>'offset')::bigint AND candidate.match_rank <= (input.request->>'offset')::bigint + 11`,
      )
      .select(sql<number>`(input.request->>'group_id')::integer`.as('group_id'))
      .select([
        'candidate.journal_entry_id',
        'candidate.revision_id',
        'candidate.kind',
        'candidate.comment',
      ])
      .orderBy('group_id')
      .orderBy('candidate.match_rank')
      .execute();
    const byGroup = new Map<number, Omit<(typeof matches)[number], 'group_id'>[]>();
    for (const { group_id, ...match } of matches) {
      const found = byGroup.get(group_id) ?? [];
      found.push(match);
      byGroup.set(group_id, found);
    }
    for (const group of chunk) {
      const found = byGroup.get(group.group_id) ?? [];
      for (const id of group.rowIds)
        possible.set(id, {
          matches: found.slice(0, 10).map((match) => ({ ...match })),
          next_matches_offset: found.length > 10 ? group.offset + 10 : null,
        });
    }
  }
  return possible;
}
