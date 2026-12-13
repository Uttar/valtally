// tenancy-family: imports
import { randomBytes, randomUUID } from 'node:crypto';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../../database.js';
import { withTenantContext } from '../../tenancy.js';
import { sessionAuthenticated } from '../../access/personal-access-tokens.js';
import { createAuditWriter } from '../../audit/service.js';
import { createOutboxWriter } from '../../events/outbox.js';
import {
  createMutationResults,
  sha256,
  IdempotencyLockTimeout,
  type MutationLockIdentity,
} from '../../commands/results.js';
import { requireBankOwner, BankConfigurationFailure, type BankOwner } from './credentials.js';
import { createBankSecretVault } from './secrets.js';
import {
  createEnableBankingProvider,
  BankProviderFailure,
  type EnableBankingProvider,
} from './enable-banking.js';

export const BANK_CALLBACK_PATH = '/bank-connections/callback';
export function bankRedirectUrl(origin: string): string {
  try {
    const url = new URL(origin);
    if (
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash ||
      !(
        url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
      )
    )
      throw new Error();
    return new URL(BANK_CALLBACK_PATH, url).href;
  } catch {
    throw new BankConfigurationFailure('validation_failed');
  }
}
type OwnerSession = BankOwner & { readonly sessionId: string };
const canonical = <T extends BankOwner>(owner: T): T => ({
  ...owner,
  actorId: owner.actorId.toLowerCase(),
  financialSpaceId: owner.financialSpaceId.toLowerCase(),
});
const connectionColumns = [
  'id',
  'credential_id',
  'institution_name',
  'institution_country',
  'status',
  'valid_until',
  'balances_observed_at',
  'created_at',
] as const;
export function createBankConnectionsService(
  db: Kysely<DatabaseSchema>,
  masterKey: Buffer,
  provider: EnableBankingProvider = createEnableBankingProvider(),
) {
  const vault = createBankSecretVault(masterKey);
  const mutations = createMutationResults();
  const audit = createAuditWriter();
  const outbox = createOutboxWriter();
  async function credentials(trx: Transaction<DatabaseSchema>, owner: BankOwner, id: string) {
    await requireBankOwner(trx, owner);
    const row = await trx
      .selectFrom('bank_provider_credentials')
      .selectAll()
      .where('financial_space_id', '=', owner.financialSpaceId)
      .where('owner_user_id', '=', owner.actorId)
      .where('id', '=', id)
      .forShare()
      .executeTakeFirst();
    if (!row || row.revoked_at !== null || row.secret_envelope === null)
      throw new BankConfigurationFailure('not_found');
    if (row.provider !== 'enable_banking' || row.application_id === null)
      throw new BankProviderFailure('bank_provider_unsupported');
    return {
      applicationId: row.application_id,
      privateKey: vault.open({ ...owner, id: row.id, provider: row.provider }, row.secret_envelope),
    };
  }
  async function begin(
    trx: Transaction<DatabaseSchema>,
    owner: BankOwner,
    operationId: MutationLockIdentity['operationId'],
    key: string,
    values: unknown[],
  ) {
    const identity = {
      ...canonical(owner),
      operationId,
      idempotencyKeyHash: sha256(key),
      requestDigest: vault.digest(JSON.stringify(values)),
    };
    try {
      await mutations.acquireLock(trx, identity);
    } catch (error) {
      if (error instanceof IdempotencyLockTimeout)
        throw new BankConfigurationFailure('idempotency_in_progress');
      throw error;
    }
    const result = await mutations.find(trx, identity);
    if (result.kind === 'conflict') throw new BankConfigurationFailure('idempotency_conflict');
    return { identity, result };
  }
  async function effects(
    trx: Transaction<DatabaseSchema>,
    owner: BankOwner,
    correlationId: string,
    id: string,
    kind:
      'bank_authorization.created' | 'bank_connection.created' | 'bank_connection.balances_updated',
    mechanism: 'owner_session' | 'scheduled' = 'owner_session',
  ) {
    const reference = { ...owner, correlationId, occurredAt: new Date() };
    await audit.append(trx, {
      ...reference,
      kind,
      targetId: id,
      authentication: { mechanism },
    });
    await outbox.append(trx, {
      ...reference,
      kind: kind === 'bank_authorization.created' ? kind : 'bank_connection.updated',
      resourceId: id,
    });
  }
  async function connection(trx: Transaction<DatabaseSchema>, owner: BankOwner, id: string) {
    await requireBankOwner(trx, owner);
    const row = await trx
      .selectFrom('bank_connections')
      .selectAll()
      .where('financial_space_id', '=', owner.financialSpaceId)
      .where('owner_user_id', '=', owner.actorId)
      .where('id', '=', id)
      .executeTakeFirst();
    if (!row) throw new BankConfigurationFailure('not_found');
    return row;
  }
  return {
    async banks(ownerInput: BankOwner, credentialId: string, country: string) {
      const owner = canonical(ownerInput);
      return withTenantContext(db, owner, async (trx) => {
        const held = await credentials(trx, owner, credentialId);
        return provider.banks(held, country);
      });
    },
    async start(
      ownerInput: OwnerSession,
      input: { credentialId: string; country: string; bank: string; origin: string; key: string },
    ) {
      const owner = canonical(ownerInput);
      const credentialId = input.credentialId.toLowerCase();
      const redirectUrl = bankRedirectUrl(input.origin);
      return withTenantContext(db, owner, async (trx) => {
        const held = await credentials(trx, owner, credentialId);
        if (!(await sessionAuthenticated(trx, owner.sessionId, owner.actorId)))
          throw new BankConfigurationFailure('authentication_required');
        const { identity, result } = await begin(trx, owner, 'startBankAuthorization', input.key, [
          credentialId,
          input.country,
          input.bank,
          redirectUrl,
          owner.sessionId,
        ]);
        if (result.kind === 'replay') {
          const previous = await trx
            .selectFrom('bank_authorizations')
            .selectAll()
            .where('financial_space_id', '=', owner.financialSpaceId)
            .where('owner_user_id', '=', owner.actorId)
            .where('id', '=', result.resourceId)
            .executeTakeFirstOrThrow();
          if (previous.connection_id || previous.expires_at.getTime() <= Date.now())
            throw new BankProviderFailure('bank_authorization_invalid');
          return {
            url: vault.open(
              { ...owner, id: previous.id, provider: 'enable_banking.authorization' },
              previous.url_envelope,
            ),
            redirect_url: redirectUrl,
          };
        }
        const bank = (await provider.banks(held, input.country)).find(
          (bank) => bank.name === input.bank && bank.country === input.country,
        );
        if (!bank) throw new BankConfigurationFailure('validation_failed');
        const id = randomUUID();
        const state = [owner.financialSpaceId, id, randomBytes(32).toString('base64url')].join('.');
        const url = await provider.authorize(held, bank, state, redirectUrl);
        await trx
          .insertInto('bank_authorizations')
          .values({
            id,
            financial_space_id: owner.financialSpaceId,
            owner_user_id: owner.actorId,
            credential_id: credentialId,
            institution_name: bank.name,
            institution_country: bank.country,
            session_digest: vault.digest(owner.sessionId),
            state_digest: vault.digest(state),
            redirect_url: redirectUrl,
            url_envelope: vault.seal(
              { ...owner, id, provider: 'enable_banking.authorization' },
              url,
            ),
            expires_at: new Date(Date.now() + 15 * 60000),
            connection_id: null,
          })
          .execute();
        const { correlationId } = await mutations.reserve(trx, identity, id);
        await effects(trx, owner, correlationId, id, 'bank_authorization.created');
        return { url, redirect_url: redirectUrl };
      });
    },
    async complete(
      ownerInput: OwnerSession,
      input: { state: string; code: string; origin: string },
    ) {
      const owner = canonical(ownerInput);
      const parts = input.state.split('.');
      if (
        parts.length !== 3 ||
        parts[0] !== owner.financialSpaceId ||
        !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(parts[1] ?? '') ||
        !/^[A-Za-z0-9_-]{43}$/.test(parts[2] ?? '')
      )
        throw new BankProviderFailure('bank_authorization_invalid');
      return withTenantContext(db, owner, async (trx) => {
        await requireBankOwner(trx, owner);
        // One callback wins before any one-time code is exercised.
        await sql`select set_config('lock_timeout','1000ms',true)`.execute(trx);
        const attempt = await trx
          .selectFrom('bank_authorizations')
          .selectAll()
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('id', '=', parts[1]!)
          .forUpdate()
          .executeTakeFirst();
        if (
          !attempt ||
          attempt.state_digest !== vault.digest(input.state) ||
          attempt.session_digest !== vault.digest(owner.sessionId) ||
          attempt.redirect_url !== bankRedirectUrl(input.origin)
        )
          throw new BankProviderFailure('bank_authorization_invalid');
        if (attempt.connection_id) return { connection_id: attempt.connection_id };
        if (attempt.expires_at.getTime() <= Date.now())
          throw new BankProviderFailure('bank_authorization_invalid');
        const held = await credentials(trx, owner, attempt.credential_id);
        const session = await provider.session(held, input.code, {
          name: attempt.institution_name,
          country: attempt.institution_country,
        });
        const id = randomUUID();
        await trx
          .insertInto('bank_connections')
          .values({
            id,
            financial_space_id: owner.financialSpaceId,
            owner_user_id: owner.actorId,
            credential_id: attempt.credential_id,
            institution_name: attempt.institution_name,
            institution_country: attempt.institution_country,
            service_id: null,
            status: 'connected',
            session_envelope: vault.seal(
              { ...owner, id, provider: 'enable_banking.session' },
              session.id,
            ),
            valid_until: new Date(session.validUntil),
            balances_observed_at: null,
          })
          .execute();
        for (const account of session.accounts)
          await trx
            .insertInto('bank_account_links')
            .values({
              id: randomUUID(),
              financial_space_id: owner.financialSpaceId,
              owner_user_id: owner.actorId,
              connection_id: id,
              source_id: account.sourceId,
              identification_hash: account.identificationHash,
              name: account.name,
              available: account.available,
              currency: account.currency,
              account_id: null,
            })
            .execute();
        await trx
          .updateTable('bank_authorizations')
          .set({ connection_id: id })
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('id', '=', attempt.id)
          .execute();
        const { identity } = await begin(trx, owner, 'completeBankAuthorization', attempt.id, [
          attempt.id,
        ]);
        const { correlationId } = await mutations.reserve(trx, identity, id);
        await effects(trx, owner, correlationId, id, 'bank_connection.created');
        return { connection_id: id };
      });
    },
    async list(ownerInput: BankOwner, cursor?: string) {
      const owner = canonical(ownerInput);
      return withTenantContext(db, owner, async (trx) => {
        await requireBankOwner(trx, owner);
        const rows = await trx
          .selectFrom('bank_connections')
          .select(connectionColumns)
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('id', '>', cursor ?? '00000000-0000-0000-0000-000000000000')
          .orderBy('id')
          .limit(51)
          .execute();
        return {
          items: rows.slice(0, 50).map((row) => ({
            ...row,
            status: row.valid_until.getTime() <= Date.now() ? ('expired' as const) : row.status,
          })),
          next_cursor: rows.length > 50 ? rows[49]!.id : null,
        };
      });
    },
    async accounts(ownerInput: BankOwner, id: string) {
      const owner = canonical(ownerInput);
      return withTenantContext(db, owner, async (trx) => {
        await connection(trx, owner, id);
        const rows = await trx
          .selectFrom('bank_account_links')
          .select(['id', 'name', 'currency', 'account_id', 'available'])
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('connection_id', '=', id)
          .orderBy('id')
          .limit(200)
          .execute();
        const result = [];
        for (const row of rows) {
          const balances = await trx
            .selectFrom('bank_balances')
            .select([
              'amount_atoms',
              'decimal_places',
              'currency',
              'balance_type',
              'observed_at',
              'source_time',
              sql<string | null>`reference_date::text`.as('reference_date'),
            ])
            .where('financial_space_id', '=', owner.financialSpaceId)
            .where('owner_user_id', '=', owner.actorId)
            .where('account_link_id', '=', row.id)
            .orderBy('balance_type')
            .limit(50)
            .execute();
          result.push({
            ...row,
            balances: balances.map((balance) => {
              const digits = balance.amount_atoms
                .replace(/^-/, '')
                .padStart(balance.decimal_places + 1, '0');
              const quantity =
                (balance.amount_atoms.startsWith('-') ? '-' : '') +
                (balance.decimal_places
                  ? digits.slice(0, -balance.decimal_places) +
                    '.' +
                    digits.slice(-balance.decimal_places)
                  : digits);
              const normalized = quantity.includes('.')
                ? quantity.replace(/0+$/, '').replace(/\.$/, '')
                : quantity;
              return {
                quantity: normalized,
                currency: balance.currency,
                type: balance.balance_type,
                observed_at: balance.observed_at,
                source_time: balance.source_time,
                reference_date: balance.reference_date,
              };
            }),
          });
        }
        return { accounts: result };
      });
    },
    async refresh(
      ownerInput: BankOwner,
      id: string,
      accountId: string,
      key: string,
      mechanism: 'owner_session' | 'scheduled' = 'owner_session',
    ) {
      const owner = canonical(ownerInput);
      return withTenantContext(db, owner, async (trx) => {
        const row = await connection(trx, owner, id);
        if (row.status !== 'connected' || row.valid_until.getTime() <= Date.now())
          throw new BankProviderFailure('bank_authorization_invalid');
        // Verify the persisted session can be recovered before using its session-scoped account UID.
        vault.open(
          { ...owner, id: row.id, provider: 'enable_banking.session' },
          row.session_envelope,
        );
        const account = await trx
          .selectFrom('bank_account_links')
          .selectAll()
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('connection_id', '=', row.id)
          .where('id', '=', accountId)
          .executeTakeFirst();
        if (!account) throw new BankConfigurationFailure('not_found');
        if (!account.available) throw new BankProviderFailure('bank_provider_unsupported');
        const { identity, result } = await begin(trx, owner, 'refreshBankBalances', key, [
          row.id,
          account.id,
        ]);
        if (result.kind === 'replay') return { connection_id: row.id };
        const held = await credentials(trx, owner, row.credential_id);
        // Serialize the fetch and replacement, so an older request cannot overwrite a newer snapshot.
        await mutations.acquireLock(trx, {
          ...identity,
          idempotencyKeyHash: sha256('balance-lock:' + account.id),
        });
        const balances = await provider.balances(held, account.source_id);
        await trx
          .deleteFrom('bank_balances')
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('account_link_id', '=', account.id)
          .execute();
        for (const balance of balances)
          await trx
            .insertInto('bank_balances')
            .values({
              id: randomUUID(),
              financial_space_id: owner.financialSpaceId,
              owner_user_id: owner.actorId,
              account_link_id: account.id,
              amount_atoms: balance.atoms,
              decimal_places: balance.scale,
              currency: balance.currency,
              balance_type: balance.type,
              observed_at: new Date(balance.observedAt),
              source_time: balance.sourceTime ? new Date(balance.sourceTime) : null,
              reference_date: balance.referenceDate,
            })
            .execute();
        await trx
          .updateTable('bank_connections')
          .set({ balances_observed_at: new Date() })
          .where('financial_space_id', '=', owner.financialSpaceId)
          .where('owner_user_id', '=', owner.actorId)
          .where('id', '=', row.id)
          .execute();
        const { correlationId } = await mutations.reserve(trx, identity, row.id);
        await effects(
          trx,
          owner,
          correlationId,
          row.id,
          'bank_connection.balances_updated',
          mechanism,
        );
        return { connection_id: row.id };
      });
    },
  };
}
export type BankConnectionsService = ReturnType<typeof createBankConnectionsService>;
