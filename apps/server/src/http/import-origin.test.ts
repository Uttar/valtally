import Fastify from 'fastify';
import { expect, it } from 'vitest';
import { registerImportRoutes } from './imports.js';
import { SHARED_SCHEMAS } from './schemas.js';
import type { StageOperation } from '../ingestion/staging.js';

it.each([
  ['owner_session', 'web'],
  ['oauth_connection', 'mcp'],
  ['personal_access_token', 'api'],
] as const)('derives draft origin from trusted %s authentication', async (mechanism, expected) => {
  const server = Fastify();
  for (const schema of SHARED_SCHEMAS) server.addSchema(schema);
  let created: unknown;
  const imports = {
    runInContext(_trx: unknown, _actor: string, _space: string, operation: StageOperation) {
      if (operation.kind === 'create') created = operation;
      return Promise.resolve({
        ok: true,
        data:
          operation.kind === 'create'
            ? {
                id: '00000000-0000-4000-8000-000000000001',
                etag: '"draft"',
                version: 1,
                status: 'uploading',
                candidate_count: 1,
                received_count: 0,
                proposal_count: 0,
                resolved_count: 0,
                expires_at: '2026-10-10T00:00:00Z',
              }
            : { drafts: [] },
      });
    },
  } as unknown as Parameters<typeof registerImportRoutes>[1]['imports'];
  const authorize = (async (
    _request: unknown,
    run: (trx: unknown, principal: unknown) => unknown,
  ) => ({
    ok: true,
    value: await run(
      {},
      { ownerUserId: 'synthetic-actor', authentication: { mechanism }, allows: () => true },
    ),
  })) as unknown as Parameters<typeof registerImportRoutes>[1]['authorize'];
  registerImportRoutes(server, { imports, authorize, admit: () => Promise.resolve(undefined) });
  try {
    const response = await server.inject({
      method: 'POST',
      url: '/spaces/00000000-0000-4000-8000-000000000001/imports',
      headers: { 'idempotency-key': 'synthetic-create' },
      payload: {
        files: [{ file_handle: 'f1', file_sha256: 'a'.repeat(64), row_count: 1, bytes: 1 }],
      },
    });
    expect(response.statusCode).toBe(201);
    expect(created).toMatchObject({ createdVia: expected });
  } finally {
    await server.close();
  }
});

it.each([true, false])(
  'import reads never purge retained data (scope allowed=%s)',
  async (allowed) => {
    const server = Fastify();
    for (const schema of SHARED_SCHEMAS) server.addSchema(schema);
    const calls: string[] = [];
    registerImportRoutes(server, {
      admit: () => Promise.resolve(undefined),
      imports: {
        runInContext: (
          _trx: unknown,
          _actor: string,
          _space: string,
          operation: StageOperation,
        ) => {
          calls.push(operation.kind);
          return Promise.resolve({ ok: false, status: 404, code: 'not_found' });
        },
      } as unknown as Parameters<typeof registerImportRoutes>[1]['imports'],
      authorize: (async (
        _request: unknown,
        run: (trx: unknown, principal: unknown) => unknown,
      ) => ({
        ok: true,
        value: await run({}, { ownerUserId: 'synthetic-actor', allows: () => allowed }),
      })) as Parameters<typeof registerImportRoutes>[1]['authorize'],
    });
    const id = '00000000-0000-4000-8000-000000000001';
    try {
      for (const path of [
        'imports',
        `imports/${id}`,
        `imports/${id}/candidates`,
        `imports/${id}/proposals`,
        `import-sessions/${id}`,
      ]) {
        const response = await server.inject({ method: 'GET', url: `/spaces/${id}/${path}` });
        expect(response.statusCode).toBe(allowed ? 404 : 403);
      }
      expect(calls).toEqual(
        allowed ? ['list', 'read', 'candidates', 'proposals', 'session_read'] : [],
      );
    } finally {
      await server.close();
    }
  },
);

it.each([false, true])(
  'purges expired drafts before checking scope and activation (scope allowed=%s)',
  async (allowed) => {
    const server = Fastify();
    for (const schema of SHARED_SCHEMAS) server.addSchema(schema);
    const calls: string[] = [];
    const id = '00000000-0000-4000-8000-000000000001';
    const tenant = {};
    registerImportRoutes(server, {
      imports: {
        runInContext: (trx: unknown, actor: string, space: string, operation: StageOperation) => {
          expect(trx).toBe(tenant);
          expect([actor, space]).toEqual(['synthetic-actor', id]);
          calls.push(operation.kind);
          return Promise.resolve({ ok: true });
        },
      } as unknown as Parameters<typeof registerImportRoutes>[1]['imports'],
      authorize: (async (
        request: { requiredScopes: string[] },
        run: (trx: unknown, principal: unknown) => unknown,
      ) => {
        expect(request.requiredScopes).toEqual([]);
        calls.push('authorize');
        return {
          ok: true,
          value: await run(tenant, {
            ownerUserId: 'synthetic-actor',
            allows: () => {
              calls.push('scope');
              return allowed;
            },
          }),
        };
      }) as unknown as Parameters<typeof registerImportRoutes>[1]['authorize'],
      admit: (trx, actor) => {
        expect(trx).toBe(tenant);
        expect(actor).toBe('synthetic-actor');
        calls.push('activation');
        return Promise.resolve({ status: 404 as const, code: 'not_found' as const });
      },
    });
    try {
      const response = await server.inject({
        method: 'POST',
        url: `/spaces/${id}/imports/${id}/cancel`,
        payload: {},
        headers: { 'idempotency-key': 'synthetic-cleanup', 'if-match': '"import-1"' },
      });
      expect(response.statusCode).toBe(allowed ? 404 : 403);
      expect(calls).toEqual(['authorize', 'purge', 'scope', ...(allowed ? ['activation'] : [])]);
    } finally {
      await server.close();
    }
  },
);

import { safeDiagnostics, mcpError } from '../mcp/errors.js';

it('discloses only bounded import scale errors to readers through HTTP and MCP', async () => {
  const server = Fastify();
  for (const schema of SHARED_SCHEMAS) server.addSchema(schema);
  const precision = {
    file_handle: 'f3',
    record: 450,
    field: 'source_quantity',
    allowed_precision: 2,
    actual_precision: 5,
  };
  let scopes: string[] = [];
  registerImportRoutes(server, {
    admit: () => Promise.resolve(undefined),
    imports: {
      runInContext: (_trx: unknown, _actor: string, _space: string, operation: StageOperation) =>
        Promise.resolve(
          operation.kind === 'purge'
            ? { ok: true }
            : { ok: false, status: 422, code: 'validation_failed', precision },
        ),
    } as unknown as Parameters<typeof registerImportRoutes>[1]['imports'],
    authorize: (async (_request: unknown, run: (trx: unknown, principal: unknown) => unknown) => ({
      ok: true,
      value: await run(
        {},
        {
          ownerUserId: 'synthetic-actor',
          allows: (scope: string) => scope === 'imports:stage' || scopes.includes(scope),
        },
      ),
    })) as Parameters<typeof registerImportRoutes>[1]['authorize'],
  });
  const id = '00000000-0000-4000-8000-000000000001';
  try {
    for (scopes of [
      [],
      ['imports:read'],
      ['configuration:read'],
      ['imports:read', 'configuration:read'],
    ]) {
      const response = await server.inject({
        method: 'POST',
        url: `/spaces/${id}/imports/${id}/finalize`,
        headers: { 'idempotency-key': 'synthetic-finalize', 'if-match': '"import-2"' },
        payload: {},
      });
      expect(response.statusCode).toBe(422);
      const body = response.json<Record<string, unknown>>();
      const expected = scopes.length === 2 ? precision : undefined;
      expect(body['import_precision']).toEqual(expected);
      const diagnostics = safeDiagnostics(body, {}, 'finalizeImportDraft');
      expect(diagnostics.import_precision).toEqual(expected);
      expect(
        JSON.stringify(mcpError('validation_failed', diagnostics)).includes('import_precision'),
      ).toBe(scopes.length === 2);
      expect(safeDiagnostics(body, {}, 'listAccounts').import_precision).toBeUndefined();
      for (const tampered of [
        { field: 'private' },
        { record: 0 },
        { file_handle: 'f17' },
        { actual_precision: 109 },
        { actual_precision: 2 },
        { amount: 'discard' },
      ]) {
        expect(
          safeDiagnostics(
            { ...body, import_precision: { ...precision, ...tampered } },
            {},
            'finalizeImportDraft',
          ).import_precision,
        ).toBeUndefined();
      }
    }
  } finally {
    await server.close();
  }
});

import { ImportSessionSchema } from '../ingestion/contracts.js';

it('relays category reasons and exact input pointers through HTTP and MCP only for catalog readers', async () => {
  const server = Fastify();
  for (const schema of SHARED_SCHEMAS) server.addSchema(schema);
  let reader = false;
  const issue = { pointer: '/bindings/0/id', code: 'invalid' };
  registerImportRoutes(server, {
    admit: () => Promise.resolve(undefined),
    imports: {
      runInContext: (_trx: unknown, _actor: string, _space: string, operation: StageOperation) => {
        if (operation.kind === 'purge') return Promise.resolve({ ok: true });
        expect(operation).toMatchObject({ kind: 'session_create', checkCategoryTargets: reader });
        return Promise.resolve({
          ok: false,
          status: 422,
          code: 'validation_failed',
          pointer: issue.pointer,
          categoryIssue: 'category_not_found',
        });
      },
    } as unknown as Parameters<typeof registerImportRoutes>[1]['imports'],
    authorize: (async (_request: unknown, run: (trx: unknown, principal: unknown) => unknown) => ({
      ok: true,
      value: await run(
        {},
        {
          ownerUserId: 'synthetic',
          allows: (scope: string) =>
            scope === 'imports:stage' || (reader && scope === 'configuration:read'),
        },
      ),
    })) as Parameters<typeof registerImportRoutes>[1]['authorize'],
  });
  const id = '00000000-0000-4000-8000-000000000001';
  try {
    for (reader of [true, false]) {
      const res = await server.inject({
        method: 'POST',
        url: `/spaces/${id}/import-sessions`,
        headers: { 'idempotency-key': 'synthetic' },
        payload: {
          files: [{ file_handle: 'f1', file_sha256: 'b'.repeat(64), bytes: 2, row_count: 1 }],
          bindings: [{ kind: 'category', source_name: 'private', id, direction: 'expense' }],
          accepted_warnings: [],
        },
      });
      expect(res.statusCode).toBe(422);
      const problem = res.json<Record<string, unknown>>();
      const expected = reader ? 'category_not_found' : undefined;
      expect(problem['import_category']).toEqual(expected);
      const diagnostics = safeDiagnostics(problem, ImportSessionSchema, 'createImportSession');
      expect(diagnostics.import_category).toEqual(expected);
      expect(diagnostics.errors).toEqual([issue]);
      expect(JSON.stringify(mcpError('validation_failed', diagnostics))).not.toContain('private');
      expect(safeDiagnostics(problem, ImportSessionSchema, 'createAccount')).not.toHaveProperty(
        'import_category',
      );
      expect(
        safeDiagnostics(
          { ...problem, import_category: 'private' },
          ImportSessionSchema,
          'createImportSession',
        ),
      ).not.toHaveProperty('import_category');
    }
  } finally {
    await server.close();
  }
});
