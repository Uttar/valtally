import { createHmac, randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import { proposalsFor, type StagedCandidate } from './candidate.js';
import type { ImportDecision } from './contracts.js';
import { createImportIdentity } from './identity.js';
import { resolveImportPlan } from './resolution.js';
import { createBankSecretVault } from './banking/secrets.js';

function fixture(transferred = false, reportingQuantity = '1.23') {
  const key = randomBytes(32);
  const targetKey = transferred ? randomBytes(32) : key;
  const spaceId = '00000000-0000-4000-8000-000000000001';
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const identity = createImportIdentity(key, spaceId);
  const definition = {
    code: 'EUR',
    kind: 'fiat' as const,
    decimalPlaces: 2,
    displayPrecision: 2,
    network: null,
    contractAddress: null,
  };
  const asset = { id: id(2), ...definition };
  const account = {
    id: id(3),
    name: 'Synthetic selected account',
    version: 1,
    accountingRole: 'asset' as const,
    assetPolicy: { asset },
  };
  const category = {
    id: id(4),
    name: 'Synthetic selected category',
    direction: 'expense' as const,
    version: 1,
  };
  const tag = { id: id(5), name: 'Synthetic selected tag' };
  const candidate: StagedCandidate = {
    file_handle: 'f1',
    file_sha256: 'a'.repeat(64),
    record: 1,
    effective_date: '2020-01-01',
    operation: 'expense',
    source_account: 'Synthetic source account',
    source_currency: 'EUR',
    source_quantity: '1.23',
    destination: null,
    category: { name: 'Synthetic source category', direction: 'expense' },
    tag: 'Synthetic source tag',
    merchant: 'Synthetic source shop',
    comment: '',
    warnings: [],
    provenance: {
      reporting_quantity: reportingQuantity,
      reporting_currency: 'EUR',
      advisory_rate: null,
      source_precision: 2,
      comparison_precision: reportingQuantity.split('.')[1]?.length ?? 0,
      system_category: 'Synthetic',
      transfer_category: null,
    },
  };
  const resources = { asset, account, category, tag };
  const original = (kind: keyof typeof resources): ImportDecision => {
    const common = { confirm_warnings: false };
    if (kind === 'asset') return { kind: 'new_asset', definition, ...common };
    if (kind === 'account')
      return {
        kind: 'new_account',
        name: account.name,
        role: 'asset',
        opening: { mode: 'none' },
        ...common,
      };
    return { kind: `new_${kind}`, name: resources[kind].name, ...common };
  };
  const proposals = proposalsFor([candidate]).map((source) => ({
    source,
    id: source.id,
    decision: {
      kind: `existing_${source.kind}`,
      id: resources[source.kind].id,
      confirm_warnings: false,
      ...(source.kind === 'account' ? { opening: { mode: 'none' } } : {}),
    } as ImportDecision,
  }));
  const mappings = proposals.map(({ source }) => ({
    source_identity: identity('label', [
      source.kind,
      source.direction,
      source.source_name,
      source.source_currency,
    ]),
    assumption_digest: identity('assumption', original(source.kind)),
    resource_kind: source.kind,
    resource_id: resources[source.kind].id,
  }));
  const results: Record<string, unknown>[] = [];
  const tables: Record<string, readonly unknown[]> = {
    import_proposals: proposals,
    import_resource_mappings: mappings,
    import_results: results,
    import_candidates: [{ candidate }],
    import_source_links: [],
    tags: [tag],
    ledger_versions: [{ version: '1' }],
    journal_entries: [],
    csv_import_identity_keys: transferred
      ? [
          {
            envelope: createBankSecretVault(targetKey).seal(
              {
                financialSpaceId: spaceId,
                actorId: spaceId,
                id: spaceId,
                provider: 'import-identity.csv/v1/easyfinance-csv.v1',
              },
              JSON.stringify({
                key: createHmac('sha256', key)
                  .update(`valtally/easyfinance-csv.v1/${spaceId}`)
                  .digest('hex'),
              }),
            ),
          },
        ]
      : [],
  };
  // Resolution owns SQL repositories; financial preparation and identity checks stay real.
  const trx = {
    selectFrom(table: string) {
      const rows = tables[table];
      if (rows === undefined) throw new Error(`Unexpected synthetic table ${table}`);
      return {
        select() {
          return this;
        },
        selectAll() {
          return this;
        },
        where() {
          return this;
        },
        orderBy() {
          return this;
        },
        limit() {
          return this;
        },
        execute() {
          return Promise.resolve(rows);
        },
        executeTakeFirst() {
          return Promise.resolve(rows[0]);
        },
      };
    },
  } as unknown as Transaction<DatabaseSchema>;
  const owners = {
    assets: {
      readAsset() {
        return Promise.resolve(asset);
      },
      inspectAssetDefinitions() {
        return Promise.resolve({ ok: true, existing: [asset] });
      },
    },
    accounts: {
      readInContext() {
        return Promise.resolve(account);
      },
    },
    categories: {
      readInContext() {
        return Promise.resolve(category);
      },
    },
  } as unknown as Parameters<typeof resolveImportPlan>[2];
  const files = [
    {
      file_handle: 'f1',
      file_sha256: candidate.file_sha256,
      row_count: 1,
      record_start: 1,
      source_row_count: 2,
      bytes: 1,
    },
  ];
  const run = (actorId = id(6)) =>
    resolveImportPlan(
      trx,
      { actorId, spaceId, draftId: id(7), files, localDate: '2020-01-02' },
      owners,
      targetKey,
    );
  return { key, targetKey, run, proposals, mappings, original, results, identity, files, asset };
}

it('preserves migrated CSV resource reuse and ranged replay for a later editor', async () => {
  const f = fixture(true);
  try {
    const previous = await f.run();
    f.results.push({
      id: 'synthetic-migrated-result',
      source_set_identity: previous.sourceSet,
      plan_digest: previous.planDigest,
      adapter_version: 'easyfinance-csv.v1',
      file_manifest: [
        {
          identity: f.identity('file', f.files[0]!.file_sha256),
          rows: 1,
          recordStart: 1,
          sourceRows: 2,
        },
      ],
      entry_count: 1,
    });
    const editor = await f.run('00000000-0000-4000-8000-000000000008');
    expect(editor.replay?.id).toBe('synthetic-migrated-result');
    expect(editor.consequences).toEqual([]);
    expect(
      editor.proposals.every((p) =>
        f.mappings.some(
          (m) => m.source_identity === p.sourceIdentity && m.assumption_digest === p.assumption,
        ),
      ),
    ).toBe(true);
  } finally {
    f.key.fill(0);
    f.targetKey.fill(0);
  }
});

it('reuses resources created by an earlier import without changing saved assumptions', async () => {
  const f = fixture();
  try {
    const resolved = await f.run();
    expect(resolved.consequences.map((x) => x.kind)).toEqual(['expense']);
    expect(resolved.consequences[0]?.merchant).toBe('Synthetic source shop');
    expect(resolved.plan.entries[0]?.merchant).toBe('Synthetic source shop');
    expect(
      resolved.proposals.every((p) =>
        f.mappings.some(
          (m) => m.source_identity === p.sourceIdentity && m.assumption_digest === p.assumption,
        ),
      ),
    ).toBe(true);
  } finally {
    f.key.fill(0);
  }
});

it('preserves the historical approved plan and replay after switching to existing resources', async () => {
  const f = fixture();
  try {
    const decisions = f.proposals.map((p) => p.decision);
    for (const p of f.proposals) p.decision = f.original(p.source.kind);
    const previous = await f.run();
    f.results.push({
      id: 'synthetic-result',
      source_set_identity: previous.sourceSet,
      plan_digest: previous.planDigest,
      adapter_version: 'easyfinance-csv.v1',
      file_manifest: [
        {
          identity: f.identity('file', f.files[0]!.file_sha256),
          rows: 1,
          recordStart: 1,
          sourceRows: 2,
        },
      ],
      entry_count: 1,
    });
    f.proposals.forEach((p, i) => {
      p.decision = decisions[i]!;
    });
    const replay = await f.run();
    expect(replay.planDigest).toBe(previous.planDigest);
    expect(replay.replay?.id).toBe('synthetic-result');
    expect(replay.consequences).toEqual([]);
  } finally {
    f.key.fill(0);
  }
});

it.each(['asset', 'account', 'category', 'tag'] as const)(
  'rejects changing the previously mapped %s ID',
  async (kind) => {
    const f = fixture();
    try {
      const p = f.proposals.find((p) => p.source.kind === kind)!;
      p.decision = { ...p.decision, id: '00000000-0000-4000-8000-000000000099' } as ImportDecision;
      await expect(f.run()).rejects.toMatchObject({ code: 'idempotency_conflict' });
    } finally {
      f.key.fill(0);
    }
  },
);

it('rejects changed opening parameters and warning confirmations', async () => {
  const f = fixture();
  try {
    const p = f.proposals.find((p) => p.source.kind === 'account')!;
    const decision = p.decision;
    p.decision = {
      ...decision,
      kind: 'existing_account',
      id: '00000000-0000-4000-8000-000000000003',
      opening: { mode: 'amount', quantity: '10', effective_date: '2020-01-01' },
    };
    await expect(f.run()).rejects.toMatchObject({ code: 'idempotency_conflict' });
    p.decision = { ...decision, confirm_warnings: true };
    await expect(f.run()).rejects.toMatchObject({ code: 'idempotency_conflict' });
  } finally {
    f.key.fill(0);
  }
});

it('rejects changed persisted asset definitions and overlapping source ranges', async () => {
  const f = fixture();
  try {
    f.asset.decimalPlaces = 3;
    await expect(f.run()).rejects.toMatchObject({ code: 'idempotency_conflict' });
    f.asset.decimalPlaces = 2;
    f.results.push({
      adapter_version: 'easyfinance-csv.v1',
      source_set_identity: 'other-set',
      file_manifest: [
        {
          identity: f.identity('file', f.files[0]!.file_sha256),
          rows: 1,
          recordStart: 1,
          sourceRows: 2,
        },
      ],
    });
    await expect(f.run()).rejects.toMatchObject({ code: 'idempotency_conflict' });
  } finally {
    f.key.fill(0);
  }
});

it('keeps high-precision reporting observations out of the posting plan', async () => {
  const f = fixture(false, '1.232456');
  try {
    const { plan } = await f.run();
    expect(plan.entries.map((entry) => entry.quantity)).toEqual(['1.23']);
  } finally {
    f.key.fill(0);
  }
});
