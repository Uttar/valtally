import { defaultAccountGroup, type AccountGroup } from './account-groups.js';
import { name } from '@gdp-ts/core';
import { UserId, SpaceId } from '../lib/ids.js';
import { userIsSpaceMember } from '../access/proofs/user-is-space-member.js';
import { createAccountWithMembership } from './account-creation.js';
import { catalogProvider } from './service-catalog.js';
// tenancy-family: ledger

import { sql, type Kysely, type Transaction } from 'kysely';
import { acquireLedgerReadLock } from './journal.js';

import type { SpacesService } from '../access/spaces.js';
import type { AssetDefinition, AssetIdentity, AssetsService } from '../assets/service.js';
import type { AuditWriter } from '../audit/service.js';
import { IdempotencyLockTimeout, type MutationResults } from '../commands/results.js';
import type { DatabaseSchema } from '../database.js';
import type { OutboxWriter } from '../events/outbox.js';
import { withTenantContext } from '../tenancy.js';

export type AccountType = 'generic' | 'cash' | 'bank';
export type AccountingRole = 'asset' | 'liability';

export interface AccountView {
  readonly iconUrl?: string | null;
  readonly walletId?: string | null;
  readonly serviceId?: string | null;
  readonly groupName?: string | null;
  readonly comment?: string | null;
  readonly accountGroup?: AccountGroup;
  readonly favorite?: boolean;
  readonly archived?: boolean;
  readonly id: string;
  readonly name: string;
  readonly accountType: AccountType;
  readonly accountingRole: AccountingRole;
  readonly normalBalance: 'debit' | 'credit';
  readonly postingSignConvention: 'debit_positive';
  readonly assetPolicy: {
    readonly kind: 'single_asset';
    readonly asset: AssetIdentity;
  };
  readonly version: number;
}

export interface CreateAccountCommand {
  readonly accountGroup?: AccountGroup | undefined;
  readonly walletId?: string;
  readonly serviceId?: string;
  readonly actorId: string;
  readonly financialSpaceId: string;
  readonly idempotencyKey: string;
  readonly name: string;
  readonly accountType: AccountType;
  readonly accountingRole: AccountingRole;
  readonly assetPolicy: {
    readonly kind: 'single_asset';
    readonly asset: { readonly id: string } | AssetDefinition;
  };
}

export interface CreateAccountResult {
  /** The immutable ordinary-command result. Current account state is read through GET. */
  readonly accountId: string;
}

export type AccountField =
  | 'service_id'
  | 'name'
  | 'account_group'
  | 'account_type'
  | 'accounting_role'
  | 'asset_policy'
  | 'asset_policy.asset.id'
  | 'asset_policy.asset.code'
  | 'asset_policy.asset.kind'
  | 'asset_policy.asset.decimal_places'
  | 'asset_policy.asset.display_precision'
  | 'asset_policy.asset.network'
  | 'asset_policy.asset.contract_address';

export type CreateAccountFailure =
  | { readonly kind: 'not_found' }
  | { readonly kind: 'idempotency_conflict' }
  | { readonly kind: 'idempotency_in_progress' }
  | { readonly kind: 'validation_failed'; readonly fields: readonly AccountField[] };

export type CreateAccountOutcome =
  | { readonly ok: true; readonly result: CreateAccountResult }
  | { readonly ok: false; readonly failure: CreateAccountFailure };

export type AccountAuthentication =
  | { readonly mechanism: 'oauth_connection'; readonly aiConnectionId: string }
  | { readonly mechanism: 'owner_session' }
  | { readonly mechanism: 'scheduled' }
  | {
      readonly mechanism: 'personal_access_token';
      readonly personalAccessTokenId: string;
    };

export interface AccountPage {
  readonly accounts: readonly AccountView[];
  readonly nextCursor: string | null;
}

export interface AccountsService {
  create(command: CreateAccountCommand): Promise<CreateAccountOutcome>;
  createInContext(
    trx: Transaction<DatabaseSchema>,
    command: CreateAccountCommand,
    authentication: AccountAuthentication,
  ): Promise<CreateAccountOutcome>;
  listForActor(
    actorId: string,
    financialSpaceId: string,
    page: {
      readonly cursor?: string | undefined;
      readonly limit: number;
      readonly state?: 'active' | 'archived' | undefined;
      readonly search?: string | undefined;
      readonly groupName?: string | undefined;
      readonly accountGroup?: AccountGroup | undefined;
      readonly favorite?: boolean | undefined;
      readonly order?: 'usage' | undefined;
    },
  ): Promise<AccountPage | undefined>;
  listInContext(
    trx: Transaction<DatabaseSchema>,
    actorId: string,
    financialSpaceId: string,
    page: {
      readonly cursor?: string | undefined;
      readonly limit: number;
      readonly state?: 'active' | 'archived' | undefined;
      readonly search?: string | undefined;
      readonly groupName?: string | undefined;
      readonly accountGroup?: AccountGroup | undefined;
      readonly favorite?: boolean | undefined;
      readonly order?: 'usage' | undefined;
    },
  ): Promise<AccountPage | undefined>;
  readForActor(
    actorId: string,
    financialSpaceId: string,
    accountId: string,
  ): Promise<AccountView | undefined>;
  readInContext(
    trx: Transaction<DatabaseSchema>,
    actorId: string,
    financialSpaceId: string,
    accountId: string,
  ): Promise<AccountView | undefined>;
}

export interface AccountsServiceOptions {
  readonly db: Kysely<DatabaseSchema>;
  readonly spaces: Pick<SpacesService, 'isMember'>;
  readonly assets: AssetsService;
  readonly mutations: MutationResults;
  readonly audit: AuditWriter;
  readonly outbox: OutboxWriter;
}

export function createAccountsService({
  db,
  spaces,
  assets,
  mutations,
  audit,
  outbox,
}: AccountsServiceOptions): AccountsService {
  async function readAccount(
    trx: Transaction<DatabaseSchema>,
    financialSpaceId: string,
    accountId: string,
  ): Promise<AccountView | undefined> {
    const account = await trx
      .selectFrom('accounts')
      .leftJoin('wallets', (join) =>
        join
          .onRef('wallets.financial_space_id', '=', 'accounts.financial_space_id')
          .onRef('wallets.id', '=', 'accounts.wallet_id'),
      )
      .leftJoin('financial_services', (join) =>
        join
          .onRef('financial_services.financial_space_id', '=', 'accounts.financial_space_id')
          .on((eb) =>
            eb(
              'financial_services.id',
              '=',
              eb.fn.coalesce('accounts.service_id', 'wallets.service_id'),
            ),
          ),
      )
      .select([
        'accounts.id',
        'accounts.name',
        'accounts.account_type',
        'accounts.accounting_role',
        'accounts.asset_policy',
        'accounts.asset_id',
        'accounts.archived_at',
        'accounts.group_name',
        'accounts.comment',
        'accounts.account_group',
        'accounts.wallet_id',
        'accounts.service_id',
        'accounts.favorite',
        'accounts.version',
        'financial_services.provider',
      ])
      .where('accounts.deleted_at', 'is', null)
      .where('accounts.financial_space_id', '=', financialSpaceId)
      .where('accounts.id', '=', accountId)
      .where('accounts.visibility', '=', 'user')
      .executeTakeFirst();
    if (account === undefined) return undefined;
    const asset = await assets.readAsset(trx, {
      financialSpaceId,
      id: account.asset_id,
    });
    if (asset === undefined) {
      return undefined;
    }
    return {
      archived: account.archived_at !== null,
      groupName: account.group_name,
      comment: account.comment,
      accountGroup: account.account_group ?? defaultAccountGroup(account.accounting_role),
      walletId: account.wallet_id,
      serviceId: account.service_id,
      iconUrl: account.provider ? (catalogProvider(account.provider)?.icon_url ?? null) : null,
      favorite: account.favorite,
      id: account.id,
      name: account.name,
      accountType: account.account_type as AccountType,
      accountingRole: account.accounting_role as AccountingRole,
      normalBalance: account.accounting_role === 'asset' ? 'debit' : 'credit',
      postingSignConvention: 'debit_positive',
      assetPolicy: { kind: account.asset_policy, asset },
      version: account.version,
    };
  }

  async function createInContext(
    trx: Transaction<DatabaseSchema>,
    command: CreateAccountCommand,
    authentication: AccountAuthentication,
  ): Promise<CreateAccountOutcome> {
    try {
      // Recheck membership before first execution and replay, within this transaction.
      const { actorId, financialSpaceId, ...fields } = command;
      return await name(
        UserId(actorId),
        SpaceId(financialSpaceId),
        trx,
        async (actor, space, transaction): Promise<CreateAccountOutcome> => {
          const membership = await userIsSpaceMember(spaces, actor, space, transaction);
          if (!membership) return { ok: false, failure: { kind: 'not_found' } };
          return createAccountWithMembership(
            { assets, mutations, audit, outbox },
            actor,
            space,
            transaction,
            fields,
            authentication,
            membership,
          );
        },
      );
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
      readonly search?: string | undefined;
      readonly groupName?: string | undefined;
      readonly accountGroup?: AccountGroup | undefined;
      readonly favorite?: boolean | undefined;
      readonly order?: 'usage' | undefined;
    },
  ): Promise<AccountPage | undefined> {
    if (!(await spaces.isMember(trx, actorId, financialSpaceId))) {
      return undefined;
    }
    let query = trx
      .selectFrom('accounts')
      .where('deleted_at', 'is', null)
      .select('id')
      .where('financial_space_id', '=', financialSpaceId)
      .where('visibility', '=', 'user')
      .orderBy('id')
      .limit(page.limit + 1);
    if (page.search)
      query = query.where((eb) =>
        eb(
          eb.fn<number>('strpos', [
            eb.fn<string>('lower', [
              eb.fn<string>('concat_ws', [eb.val(' '), eb.ref('name'), eb.ref('group_name')]),
            ]),
            eb.val(page.search!.toLowerCase()),
          ]),
          '>',
          0,
        ),
      );
    if (page.accountGroup !== undefined) {
      const group = page.accountGroup;
      query = query.where((eb) =>
        group === 'money' || group === 'liabilities'
          ? eb.or([
              eb('account_group', '=', group),
              eb.and([
                eb('account_group', 'is', null),
                eb('accounting_role', '=', group === 'liabilities' ? 'liability' : 'asset'),
              ]),
            ])
          : eb('account_group', '=', group),
      );
    }
    if (page.groupName !== undefined) query = query.where('group_name', '=', page.groupName);
    if (page.favorite !== undefined) query = query.where('favorite', '=', page.favorite);
    if (page.state)
      query = query.where('archived_at', page.state === 'active' ? 'is' : 'is not', null);
    let rows: { id: string }[];
    if (page.order === 'usage') {
      await acquireLedgerReadLock(trx, financialSpaceId);
      const directory = query.clearOrderBy().clearLimit().select(['name', 'favorite']);
      // Rank the full filtered directory before slicing. A revision counts once per
      // account even when several postings hit it; historical/deleted revisions do not count.
      const ranked = await sql<{ id: string }>`
        WITH usage AS MATERIALIZED (
          SELECT p.account_id, count(DISTINCT r.id) AS uses
          FROM journal_entries e
          JOIN journal_entry_revisions r ON r.financial_space_id = e.financial_space_id
            AND r.id = e.current_revision_id AND r.journal_entry_id = e.id
          JOIN postings p ON p.financial_space_id = r.financial_space_id
            AND p.revision_id = r.id AND p.journal_entry_id = e.id
          WHERE e.financial_space_id = ${financialSpaceId} AND r.state = 'posted'
            AND r.entry_kind <> 'opening' AND r.committed_at >= CURRENT_TIMESTAMP - INTERVAL '30 days'
          GROUP BY p.account_id
        ), ranked AS MATERIALIZED (
          SELECT a.id, row_number() OVER (
            ORDER BY a.favorite DESC, coalesce(u.uses, 0) DESC, lower(a.name) COLLATE "C", a.id
          ) AS position
          FROM (${directory}) a LEFT JOIN usage u ON u.account_id = a.id
        )
        SELECT id FROM ranked
        WHERE position > ${page.cursor ? sql`coalesce((SELECT position FROM ranked WHERE id = ${page.cursor}::uuid), 0)` : sql`0`}
        ORDER BY position LIMIT ${page.limit + 1}
      `.execute(trx);
      rows = ranked.rows;
    } else {
      if (page.cursor !== undefined) query = query.where('id', '>', page.cursor);
      rows = await query.execute();
    }
    const wanted = rows.slice(0, page.limit);
    const accounts = await Promise.all(
      wanted.map((row) => readAccount(trx, financialSpaceId, row.id)),
    );
    return {
      accounts: accounts.filter((account): account is AccountView => account !== undefined),
      nextCursor: rows.length > page.limit ? (wanted[wanted.length - 1]?.id ?? null) : null,
    };
  }

  async function readInContext(
    trx: Transaction<DatabaseSchema>,
    actorId: string,
    financialSpaceId: string,
    accountId: string,
  ): Promise<AccountView | undefined> {
    if (!(await spaces.isMember(trx, actorId, financialSpaceId))) {
      return undefined;
    }
    return readAccount(trx, financialSpaceId, accountId);
  }

  return {
    async create(command) {
      return withTenantContext(
        db,
        { financialSpaceId: command.financialSpaceId, actorId: command.actorId },
        (trx) => createInContext(trx, command, { mechanism: 'owner_session' }),
      );
    },
    createInContext,

    async listForActor(actorId, financialSpaceId, page) {
      return withTenantContext(db, { financialSpaceId, actorId }, (trx) =>
        listInContext(trx, actorId, financialSpaceId, page),
      );
    },
    listInContext,

    async readForActor(actorId, financialSpaceId, accountId) {
      return withTenantContext(db, { financialSpaceId, actorId }, (trx) =>
        readInContext(trx, actorId, financialSpaceId, accountId),
      );
    },
    readInContext,
  };
}

export interface UserAccountState {
  readonly id: string;
  readonly accountingRole: AccountingRole;
  readonly assetId: string;
  readonly version: number;
}

export async function readUserAccountState(
  trx: Transaction<DatabaseSchema>,
  financialSpaceId: string,
  accountId: string,
  allowArchived = false,
): Promise<UserAccountState | undefined> {
  const row = await trx
    .selectFrom('accounts')
    .where('deleted_at', 'is', null)
    .select(['id', 'accounting_role', 'asset_id', 'version'])
    .where('financial_space_id', '=', financialSpaceId)
    .where('id', '=', accountId)
    .where('visibility', '=', 'user')
    .$if(!allowArchived, (query) => query.where('archived_at', 'is', null))
    .executeTakeFirst();
  if (
    row === undefined ||
    (row.accounting_role !== 'asset' && row.accounting_role !== 'liability')
  ) {
    return undefined;
  }
  return {
    id: row.id,
    accountingRole: row.accounting_role,
    assetId: row.asset_id,
    version: row.version,
  };
}
