// tenancy-family: imports
import { sql, type Kysely, type Transaction, type Selectable } from 'kysely';
import type { DatabaseSchema } from '../../database.js';
import { withTenantContext } from '../../tenancy.js';
import { acquireLedgerReadLock, acquireLedgerWriteLock } from '../../ledger/journal.js';
import {
  bankHistoryMatches,
  readImportLedgerState,
  ImportLedgerError,
  type ImportLedgerEntry,
} from '../../ledger/import-batch.js';
import { parseCanonicalQuantity } from '../../ledger/opening-amount.js';
import { createMutationResults, IdempotencyLockTimeout } from '../../commands/results.js';
import { createAuditWriter } from '../../audit/service.js';
import { createOutboxWriter } from '../../events/outbox.js';
import { createBankSecretVault } from '../banking/secrets.js';
import { applyReviewedEntries } from '../review-ledger.js';
import { cryptoDataAuthenticated, type CryptoDataOwner } from './authority.js';
import { CryptoConnectionFailure } from './connections.js';
import { canonical } from './sync.js';
import {
  cryptoReviewPlan,
  cryptoReviewSourceAmounts,
  cryptoAssetMatches,
  type FeeBasis,
} from './review-model.js';
import type { CryptoTransaction } from './model.js';
import type { createCryptoImportService } from './import.js';

type Connection = Selectable<DatabaseSchema['crypto_connections']>;
type Owners = Parameters<typeof createCryptoImportService>[2];
export interface CryptoReviewDecision {
  transaction_id: string;
  revision: number;
  kind: 'import' | 'transfer' | 'link' | 'skip';
  category_id?: string;
  fee_category_id?: string;
  other_account_id?: string;
  fee_basis?: FeeBasis;
  comment?: string;
  tag_ids?: string[];
  tags?: string[];
  links?: { component_id: string; journal_entry_id: string; revision_id: string }[];
}
export interface CryptoReviewApproval {
  ledger_version: string;
  settings_version: number;
  timezone: string;
  reviewed: true;
  decisions: CryptoReviewDecision[];
}
const failure = (code: ConstructorParameters<typeof CryptoConnectionFailure>[0]): never => {
  throw new CryptoConnectionFailure(code);
};
function invalid(): never {
  return failure('validation_failed');
}
function conflict(): never {
  throw new ImportLedgerError('precondition_failed');
}

/** Identity includes the wallet/account namespace, never a connection's ephemeral UUID. */
export function cryptoReviewIdentityParts(
  owner: CryptoDataOwner,
  source: Pick<Connection, 'provider' | 'chain' | 'exchange' | 'account_identity'>,
  transactionId: string,
) {
  return [
    'crypto-review/v2',
    owner.financialSpaceId.toLowerCase(),
    owner.actorId.toLowerCase(),
    source.provider,
    source.exchange ?? source.chain,
    source.account_identity,
    transactionId,
  ];
}

export function createCryptoReviewService(
  db: Kysely<DatabaseSchema>,
  masterKey: Buffer,
  owners: Owners,
) {
  const vault = createBankSecretVault(masterKey, 'crypto');
  const mutations = createMutationResults();
  const digest = (value: unknown) => vault.digest(canonical(value));
  async function source(
    trx: Transaction<DatabaseSchema>,
    owner: CryptoDataOwner,
    id: string,
    write = false,
  ) {
    if (!(await owners.spaces.isMember(trx, owner.actorId, owner.financialSpaceId)))
      return failure('not_found');
    if (!(await cryptoDataAuthenticated(trx, owner, write)))
      return failure('authentication_required');
    const row = await trx
      .selectFrom('crypto_connections')
      .selectAll()
      .where('financial_space_id', '=', owner.financialSpaceId)
      .where('owner_user_id', '=', owner.actorId)
      .where('id', '=', id)
      .where('revoked_at', 'is', null)
      .forUpdate()
      .executeTakeFirst();
    return row ?? failure('not_found');
  }
  async function effects(
    trx: Transaction<DatabaseSchema>,
    owner: CryptoDataOwner,
    id: string,
    correlationId: string,
    kind: 'configured' | 'reviewed',
  ) {
    const common = { ...owner, correlationId, occurredAt: new Date() };
    await createAuditWriter().append(trx, {
      ...common,
      kind: `crypto_connection.${kind}`,
      targetId: id,
      authentication: { mechanism: 'owner_session' },
    });
    await createOutboxWriter().append(trx, {
      ...common,
      kind: 'crypto_connection.updated',
      resourceId: id,
    });
  }
  const identity = (owner: CryptoDataOwner, c: Connection, tx: CryptoTransaction) =>
    digest(cryptoReviewIdentityParts(owner, c, tx.id));
  async function prior(
    trx: Transaction<DatabaseSchema>,
    owner: CryptoDataOwner,
    c: Connection,
    tx: CryptoTransaction,
  ) {
    const current = await trx
      .selectFrom('crypto_review_decisions')
      .selectAll()
      .where('financial_space_id', '=', owner.financialSpaceId)
      .where('owner_user_id', '=', owner.actorId)
      .where('source_identity', '=', identity(owner, c, tx))
      .executeTakeFirst();
    if (current)
      return {
        state: current.payload_digest === digest(tx) ? current.disposition : 'changed',
        current,
      } as const;
    // Historical v1 KuCoin imports must never be imported again through the new route.
    if (c.provider === 'ccxt' && c.exchange === 'kucoin') {
      const legacy = digest([
        'crypto-source/v1',
        owner.financialSpaceId.toLowerCase(),
        owner.actorId.toLowerCase(),
        c.provider,
        c.exchange ?? c.chain,
        tx.id,
      ]);
      const imported = await trx
        .selectFrom('import_source_links')
        .select('journal_entry_id')
        .where('financial_space_id', '=', owner.financialSpaceId)
        .where('source_identity', '=', legacy)
        .executeTakeFirst();
      if (imported) return { state: 'legacy_imported', current: undefined } as const;
    }
    return { state: 'unreviewed', current: undefined } as const;
  }
  async function bindings(
    trx: Transaction<DatabaseSchema>,
    owner: CryptoDataOwner,
    id: string,
    assets: readonly string[],
  ) {
    if (!assets.length) return [];
    return trx
      .selectFrom('crypto_account_bindings')
      .selectAll()
      .where('financial_space_id', '=', owner.financialSpaceId)
      .where('owner_user_id', '=', owner.actorId)
      .where('connection_id', '=', id)
      .where('source_asset_id', 'in', assets)
      .execute();
  }
  async function mappedAccount(
    trx: Transaction<DatabaseSchema>,
    owner: CryptoDataOwner,
    saved: Awaited<ReturnType<typeof bindings>>,
    assetId: string,
  ) {
    const binding = saved.find((b) => b.source_asset_id === assetId);
    return binding
      ? owners.accounts.readInContext(
          trx,
          owner.actorId,
          owner.financialSpaceId,
          binding.account_id,
        )
      : undefined;
  }
  function effectiveDate(tx: CryptoTransaction, timezone: string) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date(tx.occurred_at));
    const get = (type: string) => parts.find((p) => p.type === type)!.value;
    return `${get('year')}-${get('month')}-${get('day')}`;
  }
  async function matching(
    trx: Transaction<DatabaseSchema>,
    owner: CryptoDataOwner,
    account: NonNullable<Awaited<ReturnType<typeof mappedAccount>>>,
    component: { id: string; amount: string; kind: string },
    date: string,
    target?: { journalEntryId: string; revisionId: string },
    offset = 0,
  ) {
    const result = await bankHistoryMatches(
      trx,
      owner.financialSpaceId,
      {
        id: account.id,
        assetId: account.assetPolicy.asset.id,
        decimalPlaces: account.assetPolicy.asset.decimalPlaces,
      },
      [
        {
          id: component.id,
          date,
          amount: component.amount,
          direction: component.kind === 'income' ? 'income' : 'expense',
        },
      ],
      target ? { target } : { rowId: component.id, offset },
    );
    return result.get(component.id) ?? { matches: [], next_matches_offset: null };
  }
  return {
    async settings(owner: CryptoDataOwner, id: string, cursor?: string) {
      return withTenantContext(db, owner, async (trx) => {
        const c = await source(trx, owner, id);
        const assets = await trx
          .selectFrom('crypto_assets')
          .select(['asset_id', 'observation'])
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('connection_id', '=', id)
          .where('asset_id', '>', cursor ?? '')
          .orderBy('asset_id')
          .limit(51)
          .execute();
        const saved = await bindings(
          trx,
          owner,
          id,
          assets.slice(0, 50).map((a) => a.asset_id),
        );
        const items = [];
        for (const asset of assets.slice(0, 50)) {
          const account = await mappedAccount(trx, owner, saved, asset.asset_id);
          items.push({
            ...asset.observation,
            account_id: account?.id ?? null,
            account_name: account?.name ?? null,
          });
        }
        return {
          id,
          name: c.name,
          version: c.review_version,
          sync_interval_hours: c.sync_interval_hours,
          last_synced_at: c.synced_at,
          sync_failed: c.last_error !== null,
          history_incomplete: !!(
            c.sync_state.pending ||
            c.sync_state.coverage_limited ||
            c.sync_state.range_coverage_limited
          ),
          history_supported:
            c.provider === 'debank' || ['kraken', 'kucoin'].includes(c.exchange ?? ''),
          assets: items,
          next_cursor: assets.length > 50 ? assets[49]!.asset_id : null,
        };
      });
    },
    async configure(
      owner: CryptoDataOwner,
      id: string,
      input: {
        expected_version: number;
        sync_interval_hours?: number | null;
        binding?: { source_asset_id: string; account_id: string };
        mapping_confirmed?: boolean;
      },
    ) {
      return withTenantContext(db, owner, async (trx) => {
        const c = await source(trx, owner, id, true);
        const priorBinding = input.binding
          ? (await bindings(trx, owner, id, [input.binding.source_asset_id])).find(
              (b) => b.source_asset_id === input.binding!.source_asset_id,
            )
          : undefined;
        if (
          (input.sync_interval_hours === undefined ||
            input.sync_interval_hours === c.sync_interval_hours) &&
          (!input.binding ||
            (input.mapping_confirmed && priorBinding?.account_id === input.binding.account_id))
        )
          return { version: c.review_version };
        if (c.review_version !== input.expected_version) conflict();
        if (
          input.sync_interval_hours !== undefined &&
          input.sync_interval_hours !== null &&
          ![6, 12, 24, 168].includes(input.sync_interval_hours)
        )
          invalid();
        if (input.binding) {
          if (!input.mapping_confirmed) invalid();
          await acquireLedgerWriteLock(trx, owner.financialSpaceId);
          const asset = await trx
            .selectFrom('crypto_assets')
            .select('observation')
            .where('financial_space_id', '=', owner.financialSpaceId)
            .where('owner_user_id', '=', owner.actorId)
            .where('connection_id', '=', id)
            .where('asset_id', '=', input.binding.source_asset_id)
            .executeTakeFirst();
          const account = await owners.accounts.readInContext(
            trx,
            owner.actorId,
            owner.financialSpaceId,
            input.binding.account_id,
          );
          if (
            !asset ||
            !account ||
            account.archived ||
            (c.provider === 'ccxt' &&
              asset.observation.symbol &&
              account.assetPolicy.asset.code !== asset.observation.symbol)
          )
            invalid();
          // Exchange identities have no inferred on-chain equivalent. The user explicitly binds them.
          if (
            c.provider === 'debank' &&
            !cryptoAssetMatches(asset.observation, account.assetPolicy.asset)
          )
            invalid();
          const existing = (await bindings(trx, owner, id, [input.binding.source_asset_id])).find(
            (b) => b.source_asset_id === input.binding!.source_asset_id,
          );
          if (existing && existing.account_id !== input.binding.account_id) conflict();
          if (!existing)
            await trx
              .insertInto('crypto_account_bindings')
              .values({
                financial_space_id: owner.financialSpaceId,
                owner_user_id: owner.actorId,
                connection_id: id,
                source_asset_id: input.binding.source_asset_id,
                account_id: input.binding.account_id,
              })
              .execute();
        }
        const version = c.review_version + 1;
        await trx
          .updateTable('crypto_connections')
          .set({
            review_version: version,
            ...(input.sync_interval_hours === undefined
              ? {}
              : {
                  sync_interval_hours: input.sync_interval_hours,
                  next_sync_at: input.sync_interval_hours === null ? null : new Date(),
                }),
          })
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('id', '=', id)
          .execute();
        const result = await mutations.reserve(
          trx,
          {
            ...owner,
            operationId: 'setCryptoReviewSettings',
            idempotencyKeyHash: digest([id, c.review_version]),
            requestDigest: digest(input),
          },
          id,
        );
        await effects(trx, owner, id, result.correlationId, 'configured');
        return { version };
      });
    },
    async read(
      owner: CryptoDataOwner,
      id: string,
      query: {
        cursor?: string;
        transaction_id?: string;
        fee_basis?: FeeBasis;
        match_component_id?: string;
        matches_offset?: string;
      } = {},
    ) {
      if (
        (query.match_component_id !== undefined && !query.transaction_id) ||
        (query.matches_offset !== undefined &&
          (!query.match_component_id || !/^(0|[1-9]\d{0,5})$/.test(query.matches_offset)))
      )
        invalid();
      return withTenantContext(db, owner, async (trx) => {
        const c = await source(trx, owner, id);
        await acquireLedgerReadLock(trx, owner.financialSpaceId);
        const state = await readImportLedgerState(trx, owner.financialSpaceId);
        const space = await owners.spaces.readInContext(trx, owner.financialSpaceId);
        const rows = await trx
          .selectFrom('crypto_history')
          .select(['transaction_id', 'revision', 'observation'])
          .distinctOn('transaction_id')
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('connection_id', '=', id)
          .$if(!!query.transaction_id, (q) => q.where('transaction_id', '=', query.transaction_id!))
          .where('transaction_id', '>', query.cursor ?? '')
          .orderBy('transaction_id')
          .orderBy('revision', 'desc')
          .limit(51)
          .execute();
        const items = [];
        for (const row of rows.slice(0, 50)) {
          const tx = row.observation;
          const previous = await prior(trx, owner, c, tx);
          const plan = cryptoReviewPlan(
            tx,
            c.provider,
            c.exchange,
            query.transaction_id === tx.id ? query.fee_basis : undefined,
          );
          const date = effectiveDate(tx, space!.timezone);
          const saved = await bindings(
            trx,
            owner,
            id,
            plan.components.flatMap((c) => [
              c.asset_id,
              ...(c.destination_asset_id ? [c.destination_asset_id] : []),
            ]),
          );
          const components = [];
          for (const component of plan.components) {
            const account = await mappedAccount(trx, owner, saved, component.asset_id);
            const destination = component.destination_asset_id
              ? await mappedAccount(trx, owner, saved, component.destination_asset_id)
              : undefined;
            const valid = (target: typeof account, amount: string) =>
              !!target &&
              !target.archived &&
              parseCanonicalQuantity(amount, target.assetPolicy.asset.decimalPlaces).ok;
            const candidates = valid(account, component.amount)
              ? await matching(
                  trx,
                  owner,
                  account!,
                  component,
                  date,
                  undefined,
                  query.match_component_id === component.id ? Number(query.matches_offset ?? 0) : 0,
                )
              : { matches: [], next_matches_offset: null };
            const matches = [];
            for (const candidate of candidates.matches) {
              if (
                component.kind === 'swap' &&
                (!valid(destination, component.destination_amount!) ||
                  !(
                    await matching(
                      trx,
                      owner,
                      destination!,
                      { ...component, kind: 'income', amount: component.destination_amount! },
                      date,
                      {
                        journalEntryId: candidate.journal_entry_id,
                        revisionId: candidate.revision_id,
                      },
                    )
                  ).matches.length)
              )
                continue;
              matches.push(candidate);
            }
            components.push({
              ...component,
              account_id: account?.id ?? null,
              account_name: account?.name ?? null,
              destination_account_id: destination?.id ?? null,
              destination_account_name: destination?.name ?? null,
              mapped:
                valid(account, component.amount) &&
                (component.kind !== 'swap' || valid(destination, component.destination_amount!)),
              matches,
              next_matches_offset: candidates.next_matches_offset,
            });
          }
          items.push({
            id: tx.id,
            revision: row.revision,
            date,
            description: tx.hash ?? tx.id,
            state: previous.state,
            reason: plan.reason,
            fee_basis_required: plan.fee_basis_required,
            source_amounts: cryptoReviewSourceAmounts(tx, c.provider, c.exchange),
            components,
          });
        }
        return {
          ledger_version: state.ledgerVersion,
          settings_version: c.review_version,
          timezone: space!.timezone,
          items,
          next_cursor: rows.length > 50 ? rows[49]!.transaction_id : null,
          sync_failed: c.last_error !== null,
          history_incomplete: !!(
            c.sync_state.pending ||
            c.sync_state.coverage_limited ||
            c.sync_state.range_coverage_limited
          ),
        };
      });
    },
    async apply(
      owner: CryptoDataOwner & { idempotencyKey: string },
      id: string,
      approval: CryptoReviewApproval,
    ) {
      return withTenantContext(db, owner, async (trx) => {
        const c = await source(trx, owner, id, true);
        const command = {
          ...owner,
          operationId: 'applyCryptoReview' as const,
          idempotencyKeyHash: digest([owner.actorId, owner.idempotencyKey]),
          requestDigest: digest([id, approval]),
        };
        try {
          await mutations.acquireLock(trx, command);
        } catch (error) {
          if (error instanceof IdempotencyLockTimeout) return failure('idempotency_in_progress');
          throw error;
        }
        const result = await mutations.find(trx, command);
        if (result.kind === 'conflict') return failure('idempotency_conflict');
        if (result.kind === 'replay') return { id };
        if (
          !approval.reviewed ||
          !approval.decisions.length ||
          approval.decisions.length > 50 ||
          approval.decisions.some(
            (d) => d.tags?.length && d.kind !== 'import' && d.kind !== 'transfer',
          ) ||
          new Set(approval.decisions.map((d) => d.transaction_id)).size !==
            approval.decisions.length
        )
          invalid();
        await acquireLedgerWriteLock(trx, owner.financialSpaceId);
        if (
          c.review_version !== approval.settings_version ||
          (await readImportLedgerState(trx, owner.financialSpaceId)).ledgerVersion !==
            approval.ledger_version
        )
          conflict();
        const space = await owners.spaces.readInContext(trx, owner.financialSpaceId);
        if (approval.timezone !== space!.timezone) conflict();
        const entries: ImportLedgerEntry[] = [];
        const dispositions: {
          decision: CryptoReviewDecision;
          tx: CryptoTransaction;
          sourceIdentity: string;
          components: {
            id: string;
            index?: number;
            journalEntryId?: string;
            revisionId?: string;
          }[];
        }[] = [];
        for (const decision of approval.decisions) {
          const row = await trx
            .selectFrom('crypto_history')
            .select(['observation', 'revision'])
            .where('financial_space_id', '=', owner.financialSpaceId)
            .where('owner_user_id', '=', owner.actorId)
            .where('connection_id', '=', id)
            .where('transaction_id', '=', decision.transaction_id)
            .orderBy('revision', 'desc')
            .limit(1)
            .executeTakeFirst();
          if (!row || row.revision !== decision.revision) conflict();
          const tx = row.observation;
          const sourceIdentity = identity(owner, c, tx);
          await sql`select pg_advisory_xact_lock(hashtextextended(${sourceIdentity},0))`.execute(
            trx,
          );
          if ((await prior(trx, owner, c, tx)).state !== 'unreviewed') conflict();
          const disposition: (typeof dispositions)[number] = {
            decision,
            tx,
            sourceIdentity,
            components: [],
          };
          dispositions.push(disposition);
          if (decision.kind === 'skip') continue;
          const plan = cryptoReviewPlan(tx, c.provider, c.exchange, decision.fee_basis);
          if (plan.reason) invalid();
          const saved = await bindings(
            trx,
            owner,
            id,
            plan.components.flatMap((c) => [
              c.asset_id,
              ...(c.destination_asset_id ? [c.destination_asset_id] : []),
            ]),
          );
          const date = effectiveDate(tx, space!.timezone);
          if (
            decision.kind === 'link' &&
            (!decision.links?.length ||
              decision.links.length > plan.components.length ||
              new Set(decision.links.map((l) => l.component_id)).size !== decision.links.length ||
              new Set(decision.links.map((l) => l.journal_entry_id)).size !==
                decision.links.length ||
              decision.links.some((l) => !plan.components.some((c) => c.id === l.component_id)))
          )
            invalid();
          for (const component of plan.components) {
            const account = await mappedAccount(trx, owner, saved, component.asset_id);
            if (!account || account.archived) invalid();
            const parsed = parseCanonicalQuantity(
              component.amount,
              account.assetPolicy.asset.decimalPlaces,
            );
            if (!parsed.ok || parsed.atoms <= 0n) invalid();
            let destination = component.destination_asset_id
              ? await mappedAccount(trx, owner, saved, component.destination_asset_id)
              : undefined;
            if (
              component.kind === 'swap' &&
              (!destination ||
                destination.archived ||
                destination.id === account.id ||
                destination.assetPolicy.asset.id === account.assetPolicy.asset.id)
            )
              invalid();
            const link =
              decision.kind === 'link'
                ? decision.links!.find((l) => l.component_id === component.id)
                : undefined;
            if (decision.kind === 'link' && !link && component.kind !== 'fee') invalid();
            if (link) {
              const target = {
                journalEntryId: link.journal_entry_id,
                revisionId: link.revision_id,
              };
              if (!(await matching(trx, owner, account, component, date, target)).matches.length)
                invalid();
              if (
                component.kind === 'swap' &&
                !(
                  await matching(
                    trx,
                    owner,
                    destination!,
                    { ...component, kind: 'income', amount: component.destination_amount! },
                    date,
                    target,
                  )
                ).matches.length
              )
                invalid();
              disposition.components.push({ id: component.id, ...target });
              continue;
            }
            const common = {
              accountId: account.id,
              accountVersion: account.version,
              assetId: account.assetPolicy.asset.id,
              quantity: component.amount,
              effectiveDate: date,
              comment: decision.comment ?? '',
              tagIds: decision.tag_ids ?? [],
              tagNames: decision.tags ?? [],
            };
            let entry: ImportLedgerEntry;
            if (
              component.kind === 'swap' ||
              (component.kind !== 'fee' && decision.kind === 'transfer')
            ) {
              if (component.kind !== 'swap') {
                destination = decision.other_account_id
                  ? await owners.accounts.readInContext(
                      trx,
                      owner.actorId,
                      owner.financialSpaceId,
                      decision.other_account_id,
                    )
                  : undefined;
                if (
                  !destination ||
                  destination.archived ||
                  destination.id === account.id ||
                  destination.assetPolicy.asset.id !== account.assetPolicy.asset.id
                )
                  invalid();
              }
              const incoming = component.kind === 'income';
              entry = {
                ...common,
                kind: 'transfer',
                ...(incoming
                  ? { accountId: destination!.id, accountVersion: destination!.version }
                  : {}),
                destinationAccountId: incoming ? account.id : destination!.id,
                destinationAccountVersion: incoming ? account.version : destination!.version,
                destinationAssetId: destination!.assetPolicy.asset.id,
                destinationQuantity: component.destination_amount ?? component.amount,
              };
            } else {
              const kind = component.kind === 'income' ? 'income' : 'expense';
              const categoryId =
                component.kind === 'fee' ? decision.fee_category_id : decision.category_id;
              const category = categoryId
                ? await owners.categories.readInContext(trx, owner.financialSpaceId, categoryId)
                : undefined;
              if (!category || category.archived || category.direction !== kind) invalid();
              entry = {
                ...common,
                kind,
                categoryId: category.id,
                categoryVersion: category.version,
              };
            }
            disposition.components.push({ id: component.id, index: entries.length });
            entries.push(entry);
          }
        }
        const reservation = await mutations.reserve(trx, command, id);
        const applied = await applyReviewedEntries(
          trx,
          {
            ...owner,
            adapter: 'crypto.v1',
            sourceIdentity: digest(['review', id, owner.idempotencyKey]),
            keyHash: digest(['review', id, owner.idempotencyKey]),
            planDigest: command.requestDigest,
            expectedLedgerVersion: approval.ledger_version,
            authentication: { mechanism: 'owner_session' },
          },
          entries,
          owners,
        );
        for (const item of dispositions) {
          await trx
            .insertInto('crypto_review_decisions')
            .values({
              financial_space_id: owner.financialSpaceId,
              owner_user_id: owner.actorId,
              source_identity: item.sourceIdentity,
              connection_id: id,
              transaction_id: item.tx.id,
              source_revision: item.decision.revision,
              payload_digest: digest(item.tx),
              disposition:
                item.decision.kind === 'skip'
                  ? 'skipped'
                  : item.decision.kind === 'link'
                    ? 'linked'
                    : 'imported',
              command_id: reservation.correlationId,
            })
            .execute();
          for (const component of item.components) {
            const linked = component.index === undefined ? component : applied[component.index]!;
            await trx
              .insertInto('crypto_review_entries')
              .values({
                financial_space_id: owner.financialSpaceId,
                owner_user_id: owner.actorId,
                source_identity: item.sourceIdentity,
                component_id: component.id,
                journal_entry_id: linked.journalEntryId!,
                revision_id: linked.revisionId!,
              })
              .execute();
          }
        }
        await effects(trx, owner, id, reservation.correlationId, 'reviewed');
        return { id };
      });
    },
  };
}
export type CryptoReviewService = ReturnType<typeof createCryptoReviewService>;
