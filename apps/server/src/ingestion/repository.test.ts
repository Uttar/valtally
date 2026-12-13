import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
} from 'kysely';
import { expect, it } from 'vitest';
import type { DatabaseSchema } from '../database.js';
import { readDraftRows } from './repository.js';

it('excludes cancelled tombstones before limiting the newest active drafts', async () => {
  const queries: string[] = [];
  const db = new Kysely<DatabaseSchema>({
    dialect: {
      createDriver: () => new DummyDriver(),
      createAdapter: () => new PostgresAdapter(),
      createQueryCompiler: () => new PostgresQueryCompiler(),
      createIntrospector: (db) => new PostgresIntrospector(db),
    },
    log: (event) => {
      if (event.level === 'query') queries.push(event.query.sql);
    },
  });
  try {
    await db
      .transaction()
      .execute((trx) => readDraftRows(trx, '00000000-0000-4000-8000-000000000001'));
    const query = queries.find((q) => q.includes('"import_drafts"'))!;
    expect(query).toContain('"status" !=');
    expect(query).toContain('order by "created_at" desc, "id"');
    expect(query).toContain('"financial_space_id" =');
    expect(query).toContain('"expires_at" >');
  } finally {
    await db.destroy();
  }
});

it('hides drafts whose import session expired before the draft itself', async () => {
  const queries: string[] = [];
  const db = new Kysely<DatabaseSchema>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new DummyDriver(),
      createIntrospector: (db) => new PostgresIntrospector(db),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
    log: (event) => {
      if (event.level === 'query') queries.push(event.query.sql);
    },
  });
  try {
    await db
      .transaction()
      .execute((trx) => readDraftRows(trx, '00000000-0000-4000-8000-000000000001'));
    const query = queries.find((q) => q.includes('"import_drafts"'))!;
    expect(query).toContain('"import_sessions"');
    expect(query).toContain('exists');
  } finally {
    await db.destroy();
  }
});

it('staging reads emit no retained-data writes while explicit cleanup remains fail-closed', async () => {
  const { createImportStagingService } = await import('./staging.js');
  const queries: string[] = [];
  const db = new Kysely<DatabaseSchema>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new DummyDriver(),
      createIntrospector: (db) => new PostgresIntrospector(db),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
    log: (event) => {
      if (event.level === 'query') queries.push(event.query.sql);
    },
  });
  const service = createImportStagingService({
    db,
    masterKey: Buffer.alloc(32, 7),
    spaces: { isMember: () => Promise.resolve(true) },
    assets: {},
    accounts: {},
    categories: {},
  } as unknown as Parameters<typeof createImportStagingService>[0]);
  const id = '00000000-0000-4000-8000-000000000001';
  try {
    await db.transaction().execute(async (trx) => {
      for (const kind of ['list', 'read', 'candidates', 'proposals', 'session_read'] as const)
        await service.runInContext(
          trx,
          id,
          id,
          kind === 'list'
            ? { kind }
            : kind === 'candidates' || kind === 'proposals'
              ? { kind, id, offset: 0 }
              : { kind, id },
        );
      expect(queries.filter((query) => /^(delete|insert|update) /i.test(query))).toEqual([]);
      expect(
        queries.find((query) => query.includes('select "id", "expires_at" from "import_sessions"')),
      ).toContain('"expires_at" >');
      queries.length = 0;
      await service.runInContext(trx, id, id, { kind: 'purge' });
      expect(queries.filter((query) => query.startsWith('delete'))).toHaveLength(2);
      expect(
        queries
          .filter((query) => query.startsWith('delete'))
          .every(
            (query) =>
              query.includes('"financial_space_id" =') && query.includes('"expires_at" <='),
          ),
      ).toBe(true);
    });
  } finally {
    await db.destroy();
  }
});

it('keeps the original range editable when a session category is unavailable', async () => {
  const { createImportStagingService, draftTag } = await import('./staging.js');
  const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
  const asset = { id: id(2), code: 'EUR', decimalPlaces: 2 };
  const category = { name: 'Example', direction: 'expense' };
  const plan = {
    accepted_warnings: [],
    bindings: [
      { kind: 'asset', source_name: 'EUR', id: asset.id },
      { kind: 'account', source_name: 'Source', source_currency: 'EUR', id: id(3) },
      { kind: 'category', source_name: category.name, direction: category.direction, id: id(4) },
    ],
  };
  const candidates = [41, 42].map((record) => ({
    candidate: {
      file_handle: 'f1',
      record,
      source_account: 'Source',
      source_currency: 'EUR',
      source_quantity: '1.23',
      category,
      operation: 'expense',
      tag: null,
      destination: null,
      provenance: {
        reporting_currency: 'EUR',
        reporting_quantity: '1.231245',
        comparison_precision: 6,
      },
    },
  }));
  const draft = {
    id: id(1),
    session_id: id(5),
    files: [{}],
    version: 2,
    status: 'uploading',
    candidate_count: 2,
    received_count: 2,
    retained_bytes: 2000,
    expires_at: new Date(),
    created_at: new Date(),
    created_via: 'mcp',
  };
  const stored: { id: string; source: unknown; decision: unknown }[] = [];
  // Exercise the real decision, serialization and revision paths against an in-memory driver.
  class Driver extends DummyDriver {
    override async acquireConnection() {
      return Object.assign(await super.acquireConnection(), {
        executeQuery: ({ sql, parameters }: { sql: string; parameters: unknown[] }) => {
          if (sql.includes('pg_try_advisory_xact_lock')) return { rows: [{ acquired: true }] };
          if (sql.startsWith('select * from "import_drafts"')) return { rows: [draft] };
          if (sql.startsWith('select "plan" from "import_sessions"')) return { rows: [{ plan }] };
          if (sql.startsWith('select "candidate" from "import_candidates"'))
            return { rows: candidates };
          if (sql.startsWith('select "id", "source", "decision" from "import_proposals"'))
            return { rows: stored };
          if (sql.startsWith('insert into "import_proposals"')) {
            for (let offset = 0; offset < parameters.length; offset += 6) {
              stored.push({
                id: String(parameters[offset]),
                source: JSON.parse(String(parameters[offset + 4])) as unknown,
                decision: JSON.parse(String(parameters[offset + 5])) as unknown,
              });
            }
          }
          if (sql.startsWith('update "import_drafts"')) {
            for (const [, key, index] of sql.matchAll(/"(\w+)" = \$(\d+)/g)) {
              if (
                [
                  'version',
                  'status',
                  'proposal_count',
                  'resolved_count',
                  'retained_bytes',
                ].includes(key!)
              )
                Object.assign(draft, { [key!]: parameters[Number(index) - 1] });
            }
            return { rows: [draft] };
          }
          return { rows: [] };
        },
      });
    }
  }
  const db = new Kysely<DatabaseSchema>({
    dialect: {
      createDriver: () => new Driver(),
      createAdapter: () => new PostgresAdapter(),
      createQueryCompiler: () => new PostgresQueryCompiler(),
      createIntrospector: (db) => new PostgresIntrospector(db),
    },
  });
  const service = createImportStagingService({
    db,
    masterKey: Buffer.alloc(32, 7),
    spaces: { isMember: () => true },
    assets: {
      readAsset: () => asset,
      inspectAssetDefinitions: () => ({ ok: true, existing: [asset] }),
    },
    accounts: { readInContext: () => ({ assetPolicy: { asset } }) },
    categories: {
      readInContext: (_trx: unknown, _space: string, target: string) =>
        target === id(4) ? undefined : { direction: target === id(6) ? 'income' : 'expense' },
    },
  } as unknown as Parameters<typeof createImportStagingService>[0]);
  try {
    await db.transaction().execute(async (trx) => {
      const run = (operation: import('./staging.js').StageOperation) =>
        service.runInContext(trx, id(8), id(9), operation);
      expect(
        await run({ kind: 'finalize', id: draft.id, key: 'finalize', etag: draftTag(draft) }),
      ).toMatchObject({
        ok: true,
        data: { status: 'resolving', resolved_count: 2, proposal_count: 3, version: 3 },
      });
      const result = await run({ kind: 'proposals', id: draft.id, offset: 0 });
      if (!result.ok || !('proposals' in result.data)) throw Error('missing proposals');
      const unresolved = result.data.proposals.filter((p) => p.decision === null);
      expect(unresolved).toHaveLength(1);
      expect(unresolved[0]).toMatchObject({
        kind: 'category',
        session_binding_issue: { code: 'invalid_category_id', record: 41, file_handle: 'f1' },
      });
      const revise = (target: string) =>
        run({
          kind: 'bulk_revise',
          id: draft.id,
          key: target,
          etag: draftTag(draft),
          decisions: [
            {
              proposal_id: unresolved[0]!.id,
              decision: { kind: 'existing_category', id: target, confirm_warnings: true },
            },
          ],
        });
      expect(await revise(id(6))).toMatchObject({
        ok: false,
        status: 422,
        pointer: '/decisions/0/decision/id',
        categoryIssue: 'category_direction_mismatch',
      });
      expect(draft.version).toBe(3);
      expect(await revise(id(7))).toMatchObject({
        ok: true,
        data: { status: 'ready', resolved_count: 3, version: 4 },
      });
      expect(plan.bindings[2]!.id).toBe(id(4));
    });
  } finally {
    await db.destroy();
  }
});

it('checks new category bindings in one tenant query, preserving retries and restricted staging', async () => {
  const { createImportStagingService } = await import('./staging.js');
  const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
  let reads = 0;
  let writes = 0;
  let previous: Record<string, unknown> | undefined;
  class Driver extends DummyDriver {
    override async acquireConnection() {
      return Object.assign(await super.acquireConnection(), {
        executeQuery: ({ sql, parameters }: { sql: string; parameters: unknown[] }) => {
          if (sql.includes('pg_try_advisory_xact_lock')) return { rows: [{ acquired: true }] };
          if (sql.startsWith('select * from "import_sessions"'))
            return { rows: previous ? [previous] : [] };
          if (sql.includes('from "categories"')) {
            reads++;
            expect(sql).toContain('"financial_space_id" =');
            expect(parameters.slice(0, 3)).toEqual([id(1), id(2), id(3)]);
            expect(parameters.length).toBe(reads === 1 ? 4 : 3);
            return {
              rows: [
                { id: id(2), direction: 'expense' },
                { id: id(3), direction: 'income' },
              ],
            };
          }
          if (sql.startsWith('select count(*)')) return { rows: [{ count: '0' }] };
          if (sql.startsWith('insert into "import_sessions"')) {
            writes++;
            previous = { id: id(4), request_digest: parameters[4], expires_at: new Date() };
            return { rows: [previous] };
          }
          return { rows: [] };
        },
      });
    }
  }
  const db = new Kysely<DatabaseSchema>({
    dialect: {
      createDriver: () => new Driver(),
      createAdapter: () => new PostgresAdapter(),
      createQueryCompiler: () => new PostgresQueryCompiler(),
      createIntrospector: (db) => new PostgresIntrospector(db),
    },
  });
  const service = createImportStagingService({
    db,
    masterKey: Buffer.alloc(32, 7),
    spaces: { isMember: () => true },
  } as unknown as Parameters<typeof createImportStagingService>[0]);
  try {
    await db.transaction().execute(async (trx) => {
      const run = (target: string, checkCategoryTargets = true) =>
        service.runInContext(trx, id(9), id(1), {
          kind: 'session_create',
          key: 'synthetic',
          checkCategoryTargets,
          plan: {
            files: [{ file_handle: 'f1', file_sha256: 'a'.repeat(64), bytes: 50, row_count: 1 }],
            bindings: [
              { kind: 'category', source_name: 'A', direction: 'expense', id: id(2) },
              { kind: 'category', source_name: 'B', direction: 'income', id: id(3) },
              { kind: 'category', source_name: 'C', direction: 'expense', id: target },
            ],
            accepted_warnings: [],
          },
        });
      expect(await run(id(8))).toMatchObject({
        ok: false,
        status: 422,
        categoryIssue: 'category_not_found',
        pointer: '/bindings/2/id',
      });
      expect(await run(id(3))).toMatchObject({
        ok: false,
        status: 422,
        categoryIssue: 'category_direction_mismatch',
        pointer: '/bindings/2/id',
      });
      expect([reads, writes]).toEqual([2, 0]);
      expect(await run(id(2))).toMatchObject({ ok: true });
      expect([reads, writes]).toEqual([3, 1]);
      expect(await run(id(2))).toMatchObject({ ok: true });
      expect(await run(id(3))).toMatchObject({ ok: false, status: 409 });
      expect([reads, writes]).toEqual([3, 1]);
      previous = undefined;
      expect(await run(id(8), false)).toMatchObject({ ok: true });
      expect([reads, writes]).toEqual([3, 2]);
    });
  } finally {
    await db.destroy();
  }
});
