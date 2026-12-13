import { hkdfSync } from 'node:crypto';
import { Kysely, PostgresDialect } from 'kysely';
import type { Pool } from 'pg';
import { expect, it } from 'vitest';
import type { DatabaseSchema } from '../../database.js';
import { createBankSecretVault } from './secrets.js';
import { createBankHistoryService } from './history.js';
import type { EnableBankingProvider } from './enable-banking.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
function fixture(application = id(4), legacy = true, bindingSpace = id(1)) {
  const sourceKey = Buffer.alloc(32, 7),
    targetKey = Buffer.alloc(32, 8);
  const owner = { financialSpaceId: id(1), actorId: id(2) };
  const namespace = ['enable_banking', id(4), 'synthetic-bank-account'];
  const vault = createBankSecretVault(targetKey);
  const envelope = vault.seal(
    {
      ...owner,
      financialSpaceId: bindingSpace,
      id: owner.actorId,
      provider: `import-identity.banking/v1/${JSON.stringify(namespace)}`,
    },
    JSON.stringify({
      key: Buffer.from(
        hkdfSync('sha256', sourceKey, Buffer.alloc(0), 'valtally/banking/request/v1', 32),
      ).toString('hex'),
      source_actor: owner.actorId,
    }),
  );
  const payload = {
    amount: '123.45',
    currency: 'EUR',
    direction: 'expense' as const,
    status: 'BOOK' as const,
    date: '2020-01-01',
    description: 'Synthetic history',
  };
  let providerCalls = 0;
  const writes: Record<string, unknown>[] = [];
  const client = {
    release() {},
    query(query: string, values: unknown[]) {
      let rows: Record<string, unknown>[] = [];
      if (query.includes("current_setting('lock_timeout')")) rows = [{ value: '0' }];
      else if (query.includes('from "financial_space_members"')) rows = [{ id: id(3) }];
      else if (query.includes('from "bank_history_runs"'))
        rows = [
          {
            id: id(5),
            account_link_id: id(6),
            page: 0,
            state: 'loading',
            row_count: 0,
            cursor_hashes: [],
            cursor_envelope: null,
            date_from: null,
            earliest_date: null,
            latest_date: null,
          },
        ];
      else if (query.includes('from "bank_account_links"'))
        rows = [
          {
            id: id(6),
            connection_id: id(7),
            source_id: 'synthetic-new-session-account',
            identification_hash: namespace[2],
            available: true,
          },
        ];
      else if (query.includes('from "bank_connections"'))
        rows = [
          {
            id: id(7),
            credential_id: id(8),
            status: 'connected',
            valid_until: new Date('2100-01-01'),
          },
        ];
      else if (query.includes('from "bank_provider_credentials"'))
        rows = [
          {
            id: id(8),
            provider: 'enable_banking',
            application_id: application,
            revoked_at: null,
            secret_envelope: vault.seal(
              { ...owner, id: id(8), provider: 'enable_banking' },
              'synthetic',
            ),
          },
        ];
      else if (query.includes('from "bank_import_identity_keys"'))
        rows =
          !legacy || (query.includes('"identification_hash" =') && application !== id(4))
            ? []
            : [{ envelope }];
      else if (query.startsWith('insert into "bank_history_rows"')) {
        const columns = query
          .slice(query.indexOf('(') + 1, query.indexOf(')'))
          .split(', ')
          .map((column) => column.replaceAll('"', ''));
        writes.push(Object.fromEntries(columns.map((column, n) => [column, values[n]])));
      } else if (query.startsWith('insert into "space_event_sequences"'))
        rows = [{ last_sequence: '1' }];
      return Promise.resolve({ rows, rowCount: rows.length, command: 'SELECT' });
    },
  };
  const db = new Kysely<DatabaseSchema>({
    dialect: new PostgresDialect({
      pool: { connect: () => Promise.resolve(client), end: async () => {} } as unknown as Pool,
    }),
  });
  const service = createBankHistoryService(
    db,
    targetKey,
    {} as Parameters<typeof createBankHistoryService>[2],
    {
      transactions: () => {
        providerCalls++;
        return Promise.resolve({
          items: [{ reference: 'synthetic-reference', ...payload }],
          continuation: null,
        });
      },
    } as unknown as EnableBankingProvider,
  );
  return {
    db,
    service,
    owner,
    writes,
    providerCalls: () => providerCalls,
    expected: createBankSecretVault(legacy ? sourceKey : targetKey).digest(
      JSON.stringify([
        'bank-history/v1',
        owner.financialSpaceId,
        owner.actorId,
        [['enable_banking', id(4)], namespace[2], ['reference', 'synthetic-reference']],
      ]),
    ),
    payloadExpected: createBankSecretVault(legacy ? sourceKey : targetKey).digest(
      JSON.stringify(['bank-history/v1', owner.financialSpaceId, owner.actorId, payload]),
    ),
  };
}

it('keeps old source and payload fingerprints when reconnect creates a new connection UUID', async () => {
  const f = fixture();
  try {
    await f.service.fetchPage(f.owner, 'synthetic-key', id(5), 0);
    expect(f.writes).toHaveLength(1);
    expect(f.writes[0]?.['source_identity']).toBe(f.expected);
    expect(f.writes[0]?.['payload_digest']).toBe(f.payloadExpected);
  } finally {
    await f.db.destroy();
  }
});
it('refuses unproven bank namespace drift before fetching another potentially overlapping page', async () => {
  const f = fixture(id(9));
  try {
    await expect(f.service.fetchPage(f.owner, 'synthetic-key', id(5), 0)).rejects.toThrow(
      'legacy_namespace_unconfirmed',
    );
    expect(f.providerCalls()).toBe(0);
    expect(f.writes).toEqual([]);
  } finally {
    await f.db.destroy();
  }
});

it('keeps native bank fingerprints unchanged when no compatibility key exists', async () => {
  const f = fixture(id(4), false);
  try {
    await f.service.fetchPage(f.owner, 'synthetic-native', id(5), 0);
    expect(f.writes[0]?.['source_identity']).toBe(f.expected);
    expect(f.writes[0]?.['payload_digest']).toBe(f.payloadExpected);
  } finally {
    await f.db.destroy();
  }
});

it('rejects an identity key transplanted from another space before provider access', async () => {
  const f = fixture(id(4), true, id(99));
  try {
    await expect(f.service.fetchPage(f.owner, 'synthetic-transplant', id(5), 0)).rejects.toThrow(
      'legacy_identity_unavailable',
    );
    expect(f.providerCalls()).toBe(0);
    expect(f.writes).toEqual([]);
  } finally {
    await f.db.destroy();
  }
});
