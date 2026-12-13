import { describe, expect, it } from 'vitest';
import { canonicalDecimal, packCandidates, operationKey } from './valtally/scripts/import-data.ts';

describe('bundled import primitives', () => {
  it('normalizes decimal strings without floating point or rounding', () => {
    expect(canonicalDecimal('-0008558.000')).toBe('-8558');
    expect(canonicalDecimal('-0.000')).toBe('0');
    expect(canonicalDecimal('9007199254740993.0100')).toBe('9007199254740993.01');
    expect(() => canonicalDecimal('1e3')).toThrow();
  });

  it('fills 200 rows while measuring the real complete UTF-8 envelope', () => {
    const rows = Array.from({ length: 450 }, () => ({ comment: 'Ж🙂'.repeat(100) }));
    const envelope = (candidates: unknown[]) => ({ jsonrpc: '2.0', id: 1, params: { candidates } });
    let calls = 0;
    expect(
      packCandidates(rows, (batch) => {
        calls++;
        return envelope(batch);
      }),
    ).toHaveLength(200);
    expect(calls).toBe(2);
    const cap = Buffer.byteLength(JSON.stringify(envelope(rows.slice(0, 37))));
    expect(packCandidates(rows, envelope, cap).length).toBe(37);
    expect(packCandidates(rows, envelope, cap - 1)).toHaveLength(36);
    const escaped = [{ comment: '"\n\\🙂' }];
    const exact = Buffer.byteLength(JSON.stringify(envelope(escaped)));
    expect(packCandidates(escaped, envelope, exact)).toEqual(escaped);
    expect(() => packCandidates(escaped, envelope, exact - 1)).toThrow('request_too_large');
    expect(() => packCandidates([{ comment: 'x'.repeat(49152) }], envelope)).toThrow();
  });

  it('compares exact operations, including both transfer sides and metadata', () => {
    const operation = {
      effective_date: '2026-01-01',
      kind: 'transfer',
      comment: '',
      category: null,
      tags: [],
      legs: [
        { account_id: 'a', asset: { id: 'eur' }, quantity: '-10.00' },
        { account_id: 'b', asset: { id: 'usd' }, quantity: '11.25' },
      ],
    };
    expect(operationKey(operation)).toBe(
      operationKey({ ...operation, legs: [...operation.legs].reverse() }),
    );
    expect(operationKey(operation)).not.toBe(operationKey({ ...operation, comment: 'different' }));
    expect(operationKey(operation)).not.toBe(
      operationKey({ ...operation, merchant: 'Synthetic shop' }),
    );
  });
});

import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import {
  runImport,
  approvePilot,
  acceptResponse,
  ImportToolError,
} from './valtally/scripts/import-runner.ts';
import type { Operation } from './valtally/scripts/import-data.ts';

const temporary: string[] = [];
afterEach(() => {
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true });
});
function fixture(count = 1, tagged = false) {
  const directory = mkdtempSync(join(tmpdir(), 'valtally-import-'));
  temporary.push(directory);
  const source = join(directory, 'source.csv');
  const csv =
    `date;amount${tagged ? ';tag' : ''}\n` +
    Array.from({ length: count }, () => `2026-01-01;-1.00${tagged ? ';ImportedTag' : ''}`).join(
      '\n',
    ) +
    '\n';
  writeFileSync(source, csv);
  const planPath = join(directory, 'plan.json'),
    checkpoint = join(directory, 'checkpoint');
  writeFileSync(
    planPath,
    JSON.stringify({
      version: 1,
      space_id: 'space',
      instance_origin: 'https://synthetic.invalid',
      accepted_warnings: [],
      files: [
        {
          path: 'source.csv',
          sha256: createHash('sha256').update(csv).digest('hex'),
          profile: {
            version: 1,
            source: 'synthetic',
            delimiter: ';',
            date_format: 'ymd',
            decimal_separator: '.',
            amount_sign: 'negative-expense',
            columns: { date: 'date', amount: 'amount', ...(tagged ? { tag: 'tag' } : {}) },
            defaults: { account: 'Bank', currency: 'EUR', expense_category: 'Food' },
          },
        },
      ],
      bindings: [
        ...(tagged
          ? [{ kind: 'tag', source_name: 'ImportedTag', id: 'tag1', target_name: 'Existing tag' }]
          : []),
        { kind: 'asset', source_name: 'EUR', id: 'eur' },
        { kind: 'account', source_name: 'Bank', source_currency: 'EUR', id: 'a' },
        { kind: 'account', source_name: 'Savings', source_currency: 'EUR', id: 'b' },
        { kind: 'category', source_name: 'Food', direction: 'expense', id: 'food' },
      ],
      target_balances: [{ account_id: 'a', asset_id: 'eur', quantity: String(-count) }],
    }),
  );
  const operations: Operation[] = [];
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const drafts = new Map<
    string,
    { rows: { effective_date: string; source_quantity: string; comment: string }[] }
  >();
  const committed = new Set<string>();
  let loseCommit = false,
    mismatch = false,
    changedPreview = false;
  const transport = async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args: structuredClone(args) });
    const query = (args['query'] ?? {}) as Record<string, string>;
    const body = (args['body'] ?? {}) as Record<string, unknown>;
    const params = args['params'] as { draft_id: string } | undefined;
    const id = params?.draft_id ?? String((args['preview_handle'] as string | undefined) ?? '');
    const version = String(1 + operations.length);
    let data: unknown;
    if (name === 'valtally_connection')
      data = {
        space: { id: 'space' },
        can_write: true,
        contract: { instance_origin: 'https://synthetic.invalid' },
      };
    else if (name === 'valtally_createImportSession') data = { session_id: 'session' };
    else if (name === 'valtally_verifyImportResults') {
      const results = (body['results'] as { result_id: string; operations_digest: string }[]).map(
        (item) => {
          const selected = operations.filter((operation) =>
            operation.id?.startsWith(item.result_id + '/'),
          );
          const digest = createHash('sha256')
            .update(JSON.stringify(selected.map(operationKey).sort()))
            .digest('hex');
          return {
            result_id: item.result_id,
            operations_digest: digest,
            verified: digest === item.operations_digest,
          };
        },
      );
      data = { ledger_version: version, verified: results.every((item) => item.verified), results };
    } else if (name === 'valtally_exportJournal') {
      const offset = Number(query['cursor'] ?? 0),
        end = offset + 50;
      data = {
        operations: operations.slice(offset, end),
        ledger_version: version,
        selection_version: '1',
        next_cursor: end < operations.length ? String(end) : null,
      };
    } else if (name === 'valtally_getAccountBalances')
      data = {
        balances: query['account_ids']!.split(',').map((account_id) => ({
          account_id,
          asset: { id: 'eur' },
          quantity: account_id === 'a' ? String(-operations.length) : '0',
          ledger_version: version,
        })),
      };
    else if (name === 'valtally_createImportDraft') {
      const id = `draft-${drafts.size}`;
      drafts.set(id, { rows: [] });
      data = { id, received_count: 0 };
    } else if (name === 'valtally_appendImportCandidates') {
      const draft = drafts.get(id)!;
      draft.rows.push(...(body['candidates'] as typeof draft.rows));
      data = { id, received_count: draft.rows.length };
    } else if (name === 'valtally_finalizeImportDraft' || name === 'valtally_reviseImportDecisions')
      data = { id, received_count: drafts.get(id)!.rows.length };
    else if (name === 'valtally_listImportProposals')
      data = {
        proposals: [
          ...(tagged
            ? [
                {
                  id: 'p4',
                  kind: 'tag',
                  source_name: 'ImportedTag',
                  source_currency: null,
                  direction: null,
                  warnings: [],
                },
              ]
            : []),
          {
            id: 'p1',
            kind: 'asset',
            source_name: 'EUR',
            source_currency: null,
            direction: null,
            warnings: [],
          },
          {
            id: 'p2',
            kind: 'account',
            source_name: 'Bank',
            source_currency: 'EUR',
            direction: null,
            warnings: [],
          },
          {
            id: 'p3',
            kind: 'category',
            source_name: 'Food',
            source_currency: null,
            direction: 'expense',
            warnings: [],
          },
        ],
        next_offset: null,
      };
    else if (name === 'valtally_previewImportPromotion' && args['refresh'])
      data = { unchanged: !changedPreview, preview_handle: id };
    else if (name === 'valtally_previewImportPromotion') {
      const draft = drafts.get(id)!,
        offset = Number(args['offset'] ?? body['offset'] ?? 0),
        end = offset + 100;
      data = {
        preview_handle: id,
        entry_count: draft.rows.length,
        warning_count: 0,
        replay: false,
        next_offset: end < draft.rows.length ? end : null,
        consequences: draft.rows.slice(offset, end).map((row) => ({
          kind: 'expense',
          effective_date: row.effective_date,
          comment: row.comment,
          postings: [
            { system: false, account: 'a', asset_id: 'eur', quantity: '-' + row.source_quantity },
            {
              system: true,
              account: 'system/food',
              asset_id: 'eur',
              quantity: row.source_quantity,
            },
          ],
        })),
      };
    } else if (name === 'valtally_commitImportPromotion') {
      const draft = drafts.get(id)!;
      if (!committed.has(id)) {
        for (const row of draft.rows)
          operations.push({
            id: `${id}/entry-${operations.length}`,
            effective_date: row.effective_date,
            kind: 'expense',
            category: { id: 'food' },
            comment: mismatch ? 'wrong' : row.comment,
            tags: tagged ? ['Existing tag'] : [],
            legs: [{ account_id: 'a', asset: { id: 'eur' }, quantity: '-' + row.source_quantity }],
          });
        committed.add(id);
      }
      if (loseCommit) {
        loseCommit = false;
        throw new Error('transport_lost');
      }
      data = { result_id: id, entry_count: draft.rows.length, replayed: false };
    } else throw new Error('unexpected_tool');
    return Promise.resolve({
      content: [
        {
          type: 'text',
          text: JSON.stringify({ status: 200, data, etag: `"${id}-${calls.length}"` }),
        },
      ],
    });
  };
  return {
    source,
    planPath,
    checkpoint,
    calls,
    operations,
    transport,
    loseCommit: () => {
      loseCommit = true;
    },
    changePreview: () => {
      changedPreview = true;
    },
    mismatch: () => {
      mismatch = true;
    },
  };
}

describe('resumable MCP executor', () => {
  it('gates the pilot, fills requests, verifies affected balances and stops after one final reconciliation', async () => {
    const f = fixture(425);
    const pilot = await runImport(f.planPath, f.checkpoint, f.transport, true);
    expect(pilot['status']).toBe('awaiting_pilot');
    expect(f.operations).toHaveLength(0);
    approvePilot(f.checkpoint, String(pilot['preview_handle']));
    const result = await runImport(f.planPath, f.checkpoint, f.transport);
    expect(result).toMatchObject({ status: 'completed', verified: 425 });
    expect(f.calls.filter((call) => call.name.endsWith('exportJournal'))).toHaveLength(0);
    expect(f.calls.filter((call) => call.name.endsWith('verifyImportResults'))).toHaveLength(5);
    const uploads = f.calls.filter((call) => call.name.endsWith('appendImportCandidates'));
    expect(
      uploads.map((call) => (call.args['body'] as { candidates: unknown[] }).candidates.length),
    ).toEqual([20, 100, 200, 50, 55]);
    const balanceReads = f.calls.filter((call) => call.name.endsWith('getAccountBalances'));
    expect(
      balanceReads
        .slice(1, -1)
        .every((call) => (call.args['query'] as { account_ids: string }).account_ids === 'a'),
    ).toBe(true);
    const count = f.calls.length;
    expect(await runImport(f.planPath, f.checkpoint, f.transport)).toMatchObject({
      status: 'completed',
    });
    expect(f.calls).toHaveLength(count);
  });
  it('keeps pilot approval for renewal but rejects changed consequences before committing', async () => {
    const f = fixture();
    const pilot = await runImport(f.planPath, f.checkpoint, f.transport, true);
    approvePilot(f.checkpoint, String(pilot['preview_handle']));
    f.changePreview();
    await expect(runImport(f.planPath, f.checkpoint, f.transport)).rejects.toThrow(
      'preview_changed',
    );
    expect(f.operations).toHaveLength(0);
    expect(f.calls.filter((call) => call.name.endsWith('commitImportPromotion'))).toHaveLength(0);
  });
  it('retries an uncertain commit with the identical handle and never duplicates entries', async () => {
    const f = fixture();
    const pilot = await runImport(f.planPath, f.checkpoint, f.transport, true);
    approvePilot(f.checkpoint, String(pilot['preview_handle']));
    f.loseCommit();
    await expect(runImport(f.planPath, f.checkpoint, f.transport)).rejects.toThrow(
      'transport_lost',
    );
    expect(await runImport(f.planPath, f.checkpoint, f.transport)).toMatchObject({
      status: 'completed',
    });
    const commits = f.calls.filter((call) => call.name.endsWith('commitImportPromotion'));
    expect(commits).toHaveLength(2);
    expect(commits[0]!.args).toEqual(commits[1]!.args);
    expect(f.operations).toHaveLength(1);
  });
  it('rejects changed sources before sending another request', async () => {
    const f = fixture();
    await runImport(f.planPath, f.checkpoint, f.transport, true);
    const count = f.calls.length;
    writeFileSync(f.source, 'changed');
    await expect(runImport(f.planPath, f.checkpoint, f.transport)).rejects.toThrow(
      'source_changed_or_duplicate',
    );
    expect(f.calls).toHaveLength(count);
  });
  it('does not call a balanced but incorrect operation verified', async () => {
    const f = fixture();
    const pilot = await runImport(f.planPath, f.checkpoint, f.transport, true);
    approvePilot(f.checkpoint, String(pilot['preview_handle']));
    f.mismatch();
    await expect(runImport(f.planPath, f.checkpoint, f.transport)).rejects.toThrow(
      'operation_mismatch',
    );
    const state = JSON.parse(readFileSync(join(f.checkpoint, 'checkpoint.json'), 'utf8')) as {
      status: string;
    };
    expect(state.status).not.toBe('completed');
  });
  it('relays one exact native tool request and requires its matching response', async () => {
    const f = fixture();
    const next = await runImport(f.planPath, f.checkpoint, undefined, true, {
      space: { id: 'space' },
      can_write: true,
      contract: { instance_origin: 'https://synthetic.invalid' },
    });
    const request = next['request'] as {
      id: number;
      tool: string;
      arguments: Record<string, unknown>;
    };
    const result = await f.transport(request.tool, request.arguments);
    expect(() => acceptResponse(f.checkpoint, request.id + 1, result)).toThrow(
      'unexpected_response',
    );
    acceptResponse(f.checkpoint, request.id, result);
    expect(
      (
        await runImport(f.planPath, f.checkpoint, undefined, false, {
          space: { id: 'space' },
          can_write: true,
          contract: { instance_origin: 'https://synthetic.invalid' },
        })
      )['request'],
    ).toMatchObject({
      id: request.id + 1,
      tool: 'valtally_getAccountBalances',
    });
  });
});

it('compares public journal string tags against the selected target name', async () => {
  const f = fixture(1, true);
  const pilot = await runImport(f.planPath, f.checkpoint, f.transport, true);
  approvePilot(f.checkpoint, String(pilot['preview_handle']));
  expect(await runImport(f.planPath, f.checkpoint, f.transport)).toMatchObject({
    status: 'completed',
  });
  expect(f.operations[0]!.tags).toEqual(['Existing tag']);
  expect(operationKey(f.operations[0]!)).not.toBe(
    operationKey({ ...f.operations[0]!, tags: ['Another tag'] }),
  );
});
it('rejects a different live instance on resume before another mutation', async () => {
  const f = fixture();
  const pilot = await runImport(f.planPath, f.checkpoint, f.transport, true);
  approvePilot(f.checkpoint, String(pilot['preview_handle']));
  const count = f.calls.length;
  await expect(
    runImport(f.planPath, f.checkpoint, () =>
      Promise.resolve({
        data: {
          space: { id: 'space' },
          can_write: true,
          contract: { instance_origin: 'https://different.invalid' },
        },
      }),
    ),
  ).rejects.toThrow('connection_mismatch');
  expect(f.calls).toHaveLength(count);
  expect(f.operations).toHaveLength(0);
});
it('retains safe MCP error diagnostics and the pending identity', async () => {
  const f = fixture();
  const live = {
    space: { id: 'space' },
    can_write: true,
    contract: { instance_origin: 'https://synthetic.invalid' },
  };
  const next = await runImport(f.planPath, f.checkpoint, undefined, true, live);
  const request = next['request'] as { id: number };
  const result = {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          ok: false,
          code: 'precondition_failed',
          status: 412,
          correlation_id: '11111111-1111-4111-8111-111111111111',
          recovery: 'reread_and_reconcile',
          detail: 'private input',
        }),
      },
    ],
  };
  expect(() => acceptResponse(f.checkpoint, request.id, result)).toThrow('precondition_failed');
  const state = JSON.parse(readFileSync(join(f.checkpoint, 'checkpoint.json'), 'utf8')) as {
    pending: { id: number };
    last_error: { code: string; status: number };
  };
  expect(state.pending.id).toBe(request.id);
  expect(state.last_error).toMatchObject({ code: 'precondition_failed', status: 412 });
  expect(JSON.stringify(state.last_error)).not.toContain('private input');
});
it('ships the executable and all its dependencies in the runtime artifact', async () => {
  const packager = (await import(
    new URL('../../../scripts/package-runtime-skill.js', import.meta.url).href
  )) as { buildArtifact: () => Promise<{ files: Record<string, { content: string }> }> };
  const artifact = await packager.buildArtifact();
  for (const path of [
    'scripts/import-runner.ts',
    'scripts/import-data.ts',
    'scripts/problem-details.ts',
    'scripts/import-bridge.js',
    'references/import-runner.md',
  ])
    expect(artifact.files[path]!.content.length).toBeGreaterThan(0);
});

it('runs the shipped code-mode bridge through its real file relay', async () => {
  const f = fixture();
  const runner = fileURLToPath(new URL('./valtally/scripts/import-runner.ts', import.meta.url));
  const bridge = eval(
    readFileSync(new URL('./valtally/scripts/import-bridge.js', import.meta.url), 'utf8'),
  ) as (args: {
    tools: Record<string, unknown>;
    toolNames: Record<string, string>;
    runner: string;
    plan: string;
    checkpoint: string;
    approvedPlan?: boolean;
  }) => Promise<Record<string, unknown>>;
  const toolNames: Record<string, string> = {};
  const precision = {
    file_handle: 'f1',
    record: 3,
    field: 'source_quantity',
    allowed_precision: 2,
    actual_precision: 3,
  };
  let failFinalize = true;
  let queued = '',
    failedWrite = false,
    waits = 0,
    failRead = true;
  const localTools: Record<string, unknown> = {
    exec_command: async ({ cmd }: { cmd: string }) => {
      queued = cmd;
      return Promise.resolve({ session_id: 123, output: '' });
    },
    write_stdin: async ({ yield_time_ms }: { yield_time_ms: number }) => {
      expect(yield_time_ms).toBe(30000);
      waits++;
      return Promise.resolve({
        exit_code: 0,
        output: execSync(queued, { encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 }),
      });
    },
    apply_patch: async (patch: string) => {
      if (failedWrite) return Promise.resolve({ isError: true });
      const lines = patch.split('\n');
      const path = lines[1]!.slice('*** Add File: '.length);
      const content = lines
        .slice(2, -1)
        .map((line) => line.slice(1))
        .join('\n');
      if (path.includes('/relay-response-')) {
        writeFileSync(path, content.slice(0, 10), { mode: 0o600 });
        await new Promise((resolve) => setTimeout(resolve, 120));
      }
      writeFileSync(path, content, { mode: 0o600 });
      return Promise.resolve({ isError: false });
    },
  };
  for (const name of [
    'connection',
    'exportJournal',
    'getAccountBalances',
    'createImportDraft',
    'appendImportCandidates',
    'finalizeImportDraft',
    'listImportProposals',
    'reviseImportDecisions',
    'createImportSession',
    'verifyImportResults',
    'previewImportPromotion',
    'commitImportPromotion',
  ]) {
    const tool = 'valtally_' + name;
    toolNames[tool] = tool;
    localTools[tool] = (args: Record<string, unknown>) => {
      if (failRead && name === 'getAccountBalances') {
        failRead = false;
        return Promise.resolve({
          isError: true,
          content: [
            { type: 'text', text: JSON.stringify({ code: 'internal_error', status: 500 }) },
          ],
        });
      }
      if (failFinalize && name === 'finalizeImportDraft') {
        failFinalize = false;
        return Promise.resolve({
          isError: true,
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                code: 'validation_failed',
                status: 422,
                import_precision: precision,
                detail: 'private input',
              }),
            },
          ],
        });
      }
      return f.transport(tool, args);
    };
  }
  const args = { tools: localTools, toolNames, runner, plan: f.planPath, checkpoint: f.checkpoint };
  expect(await bridge({ ...args, approvedPlan: true })).toMatchObject({
    status: 'blocked',
    code: 'internal_error',
  });
  expect(await bridge({ ...args, approvedPlan: true })).toEqual({
    status: 'blocked',
    code: 'validation_failed',
    diagnostic: { status: 422, code: 'validation_failed', import_precision: precision },
  });
  expect(f.operations).toHaveLength(0);
  const pilot = await bridge({ ...args, approvedPlan: true });
  expect(pilot['status']).toBe('awaiting_pilot');
  approvePilot(f.checkpoint, String(pilot['preview_handle']));
  failedWrite = true;
  await expect(bridge(args)).rejects.toThrow('relay_file_write_failed');
  expect(f.operations).toHaveLength(0);
  failedWrite = false;
  f.loseCommit();
  await expect(bridge(args)).rejects.toThrow('transport_lost');
  expect(await bridge(args)).toMatchObject({ status: 'completed' });
  const count = f.calls.length;
  expect(await bridge(args)).toMatchObject({ status: 'completed' });
  expect(f.calls).toHaveLength(count);
  expect(waits).toBeGreaterThan(0);
}, 20000);

it('keeps bounded precision diagnostics without source values', () => {
  const precision = {
    file_handle: 'f3',
    record: 450,
    field: 'destination.quantity',
    allowed_precision: 2,
    actual_precision: 5,
  };
  const problem = {
    status: 422,
    code: 'validation_failed',
    import_precision: { ...precision, comment: 'private' },
  };
  expect(new ImportToolError(problem).diagnostic).toEqual({
    ...problem,
    import_precision: precision,
  });
  for (const changed of [
    { record: 0 },
    { field: 'private' },
    { actual_precision: 2 },
    { allowed_precision: -1 },
  ]) {
    expect(
      new ImportToolError({ ...problem, import_precision: { ...precision, ...changed } })
        .diagnostic,
    ).not.toHaveProperty('import_precision');
  }
});

it('stops before replaying an unavailable session category and retains only its location', async () => {
  const f = fixture();
  const issue = { code: 'invalid_category_id', file_handle: 'f1', record: 1 };
  await expect(
    runImport(
      f.planPath,
      f.checkpoint,
      async (tool, args) => {
        if (tool !== 'valtally_listImportProposals') return f.transport(tool, args);
        return {
          data: {
            next_offset: null,
            proposals: [
              { kind: 'category', session_binding_issue: { ...issue, label: 'private' } },
            ],
          },
        };
      },
      true,
    ),
  ).rejects.toMatchObject({ diagnostic: issue });
  expect(f.calls.some((c) => c.name.includes('reviseImport') || c.name.includes('Promotion'))).toBe(
    false,
  );
  expect(f.operations).toHaveLength(0);
  expect(
    (
      JSON.parse(readFileSync(join(f.checkpoint, 'checkpoint.json'), 'utf8')) as {
        last_error: unknown;
      }
    ).last_error,
  ).toEqual(issue);
});

it('retains the category failure reason and binding index without financial data', () => {
  const problem = {
    status: 422,
    code: 'validation_failed',
    import_category: 'category_not_found',
    errors: [{ pointer: '/bindings/5/id', code: 'invalid' }],
  };
  expect(new ImportToolError({ ...problem, name: 'private' }).diagnostic).toEqual(problem);
  expect(
    new ImportToolError({ ...problem, import_category: 'private' }).diagnostic,
  ).not.toHaveProperty('import_category');
});

it.each(['precision', 'category'])(
  'locates a %s issue in the second session file without changing draft handles',
  async (kind) => {
    const f = fixture();
    const plan = JSON.parse(readFileSync(f.planPath, 'utf8')) as {
      files: { path: string; sha256: string }[];
    };
    const csv = 'date;amount\n2026-01-02;-1.00\n';
    writeFileSync(join(f.planPath, '..', 'second.csv'), csv);
    plan.files.push({
      ...plan.files[0]!,
      path: 'second.csv',
      sha256: createHash('sha256').update(csv).digest('hex'),
    });
    writeFileSync(f.planPath, JSON.stringify(plan));
    const pilot = await runImport(f.planPath, f.checkpoint, f.transport, true);
    approvePilot(f.checkpoint, String(pilot['preview_handle']));
    const location = { file_handle: 'f1', record: 1 };
    const issue = { code: 'invalid_category_id', ...location };
    const problem = {
      status: 422,
      code: 'validation_failed',
      import_precision: {
        ...location,
        field: 'source_quantity',
        allowed_precision: 2,
        actual_precision: 3,
      },
    };
    const diagnostic = { ...(kind === 'precision' ? problem : issue), session_file_handle: 'f2' };
    await expect(
      runImport(f.planPath, f.checkpoint, async (tool, args) => {
        if (kind === 'precision' && tool === 'valtally_finalizeImportDraft') return problem;
        if (kind === 'category' && tool === 'valtally_listImportProposals')
          return {
            data: {
              next_offset: null,
              proposals: [{ kind: 'category', session_binding_issue: issue }],
            },
          };
        return f.transport(tool, args);
      }),
    ).rejects.toMatchObject({ diagnostic });
    const checkpoint = JSON.parse(readFileSync(join(f.checkpoint, 'checkpoint.json'), 'utf8')) as {
      last_error: unknown;
    };
    expect(checkpoint.last_error).toEqual(diagnostic);
    expect(
      f.calls.filter((c) => c.name === 'valtally_createImportDraft').map((c) => c.args['body']),
    ).toMatchObject([{ files: [{ file_handle: 'f1' }] }, { files: [{ file_handle: 'f1' }] }]);
    expect(f.operations).toHaveLength(1);
  },
);
