import {
  importCategoryProjection,
  importPrecisionProjection,
  quotaProjection,
} from './problem-details.ts';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { createHash, randomUUID } from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  existsSync,
  unlinkSync,
  openSync,
  closeSync,
  lstatSync,
} from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  addDecimal,
  binding,
  canonicalDecimal,
  expectedOperation,
  packCandidates,
  prepareImport,
  requireImport,
  sameOperations,
  operationKey,
  type Binding,
} from './import-data.ts';

export interface ToolRequest {
  id: number;
  tool: string;
  arguments: Record<string, unknown>;
}
export type CallTool = (name: string, args: Record<string, unknown>) => Promise<unknown>;
interface Response<T> {
  data: T;
  etag?: string;
}
interface Checkpoint {
  version: 1;
  plan_hash: string;
  status: 'running' | 'awaiting_pilot' | 'completed';
  verified: number;
  approved_handle?: string;
  pilot_handle?: string;
  pending?: ToolRequest;
  session_file_handle?: string;
  last_error?: Record<string, unknown>;
}
interface Balance {
  account_id: string;
  asset: { id: string };
  quantity: string;
  ledger_version: string;
}
interface Draft {
  id: string;
  received_count: number;
  status?: string;
}
interface Proposal {
  session_binding_issue?: { code: 'invalid_category_id'; file_handle: string; record: number };
  id: string;
  kind: Binding['kind'];
  source_name: string;
  source_currency: string | null;
  direction: string | null;
  warnings: string[];
}
interface Preview {
  preview_handle: string;
  entry_count: number;
  warning_count: number;
  replay: boolean;
  next_offset: number | null;
  consequences: {
    kind: string;
    effective_date: string;
    merchant?: string | null;
    comment: string | null;
    postings: { system: boolean; account: string; asset_id: string; quantity: string }[];
  }[];
}
class NeedsRequest extends Error {
  readonly request: ToolRequest;
  constructor(request: ToolRequest) {
    super('request_required');
    this.request = request;
  }
}
const json = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8')) as unknown;
function save(path: string, value: unknown): void {
  const temporary = `${path}.${randomUUID()}.tmp`;
  const fd = openSync(temporary, 'wx', 0o600);
  try {
    writeFileSync(fd, JSON.stringify(value));
  } finally {
    closeSync(fd);
  }
  renameSync(temporary, path);
}
export class ImportToolError extends Error {
  readonly diagnostic: Record<string, unknown>;
  constructor(body: Record<string, unknown>) {
    const code =
      typeof body['code'] === 'string' && /^[a-z_]{1,64}$/.test(body['code'])
        ? body['code']
        : 'mcp_tool_failed';
    super(code);
    this.diagnostic = { code };
    const category = importCategoryProjection(body['status'], body);
    if (category) this.diagnostic['import_category'] = category;
    const precision = importPrecisionProjection(body['status'], body);
    if (precision) this.diagnostic['import_precision'] = precision;
    if (
      code === 'invalid_category_id' &&
      typeof body['file_handle'] === 'string' &&
      /^f(?:[1-9]|1[0-6])$/.test(body['file_handle']) &&
      typeof body['record'] === 'number' &&
      Number.isInteger(body['record']) &&
      body['record'] >= 1 &&
      body['record'] <= 100000
    ) {
      this.diagnostic['file_handle'] = body['file_handle'];
      this.diagnostic['record'] = body['record'];
    }
    if (code === 'operation_limit_reached')
      this.diagnostic['quota'] = quotaProjection(body['quota']);
    if (Number.isInteger(body['status'])) this.diagnostic['status'] = body['status'];
    if (
      typeof body['correlation_id'] === 'string' &&
      /^[a-f0-9-]{36}$/i.test(body['correlation_id'])
    )
      this.diagnostic['correlation_id'] = body['correlation_id'];
    if (
      [
        'reauthorize',
        'reread_and_reconcile',
        'refresh_preview',
        'check_result_or_retry_same_request',
        'correct_input',
        'inspect_and_resolve',
        'change_capacity_or_entitlement_then_retry',
      ].includes(String(body['recovery']))
    )
      this.diagnostic['recovery'] = body['recovery'];
    if (Array.isArray(body['errors']))
      this.diagnostic['errors'] = body['errors']
        .slice(0, 20)
        .filter(
          (item: { pointer?: unknown; code?: unknown }) =>
            typeof item?.pointer === 'string' &&
            /^[/a-zA-Z0-9_]{0,512}$/.test(item.pointer) &&
            ['invalid', 'required', 'unexpected'].includes(String(item.code)),
        )
        .map((item: { pointer: string; code: string }) => ({
          pointer: item.pointer,
          code: item.code,
        }));
  }
}
function rememberError(checkpoint: Checkpoint, error: ImportToolError) {
  const handle = checkpoint.session_file_handle;
  const diagnostic = error.diagnostic;
  if (
    typeof handle === 'string' &&
    /^f(?:[1-9]|1[0-6])$/.test(handle) &&
    (diagnostic['import_precision'] || diagnostic['file_handle'])
  ) {
    diagnostic['session_file_handle'] = handle;
  }
  checkpoint.last_error = diagnostic;
}
function blocked(error: unknown) {
  return {
    status: 'blocked',
    code:
      error instanceof Error && /^[a-z_]+$/.test(error.message)
        ? error.message
        : 'import_runner_failed',
    ...(error instanceof ImportToolError ? { diagnostic: error.diagnostic } : {}),
  };
}
function unpack<T>(raw: unknown): Response<T> {
  const result = raw as { isError?: boolean; content?: { type: string; text?: string }[] };
  requireImport(result, 'mcp_tool_failed');
  let body: Record<string, unknown>;
  try {
    body = result.content
      ? (JSON.parse(result.content.find((item) => item.type === 'text')?.text ?? 'null') as Record<
          string,
          unknown
        >)
      : (raw as Record<string, unknown>);
  } catch {
    throw new ImportToolError({ code: 'mcp_tool_failed' });
  }
  if (
    !body ||
    result.isError ||
    Number(body['status']) >= 400 ||
    body['ok'] === false ||
    body['error']
  )
    throw new ImportToolError(body ?? {});
  return ('data' in body ? body : { data: body }) as unknown as Response<T>;
}
function acquireLock(directory: string, name = 'runner.lock'): string {
  const lock = join(directory, name);
  if (existsSync(lock)) {
    const pid = Number(readFileSync(lock, 'utf8'));
    requireImport(Number.isSafeInteger(pid) && pid > 0, 'invalid_runner_lock');
    try {
      process.kill(pid, 0);
      throw new Error('runner_already_active');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      unlinkSync(lock);
    }
  }
  const fd = openSync(lock, 'wx', 0o600);
  try {
    writeFileSync(fd, String(process.pid));
  } finally {
    closeSync(fd);
  }
  return lock;
}
function withLock<T>(directory: string, run: () => T): T {
  const lock = acquireLock(directory);
  try {
    return run();
  } finally {
    unlinkSync(lock);
  }
}
/** Only the client owns credentials. This function accepts its existing MCP tool callback. */
export async function runImport(
  planPath: string,
  directory: string,
  callTool?: CallTool,
  approvePlan = false,
  liveConnection?: unknown,
): Promise<Record<string, unknown>> {
  const prepared = prepareImport(resolve(planPath));
  const { plan, hash, batches } = prepared;
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = lstatSync(directory);
  requireImport(
    stat.isDirectory() && !stat.isSymbolicLink() && (stat.mode & 0o077) === 0,
    'private_checkpoint_required',
  );
  const checkpointPath = join(directory, 'checkpoint.json');
  const lock = acquireLock(directory);
  let checkpoint!: Checkpoint;
  try {
    if (existsSync(checkpointPath)) {
      checkpoint = json(checkpointPath) as Checkpoint;
      requireImport(checkpoint.version === 1 && checkpoint.plan_hash === hash, 'plan_changed');
    } else {
      requireImport(approvePlan, 'plan_confirmation_required');
      checkpoint = { version: 1, plan_hash: hash, status: 'running', verified: 0 };
      save(checkpointPath, checkpoint);
    }
    if (checkpoint.status === 'completed')
      return { status: 'completed', verified: checkpoint.verified };
    let sequence = 0;
    let connectionChecked = false;
    const persist = () => save(checkpointPath, checkpoint);
    const rpc = (request: ToolRequest) => ({
      jsonrpc: '2.0',
      id: request.id,
      method: 'tools/call',
      params: { name: request.tool, arguments: request.arguments },
    });
    const request = (tool: string, args: Record<string, unknown>): ToolRequest => ({
      id: sequence,
      tool: `valtally_${tool}`,
      arguments: args,
    });
    const call = async <T>(tool: string, args: Record<string, unknown>): Promise<Response<T>> => {
      const next = request(tool, args);
      const resultPath = join(directory, `response-${sequence++}.json`);
      if (existsSync(resultPath)) {
        const cached = json(resultPath) as { request: ToolRequest; result: unknown };
        requireImport(
          JSON.stringify(cached.request) === JSON.stringify(next),
          'checkpoint_request_changed',
        );
        if (checkpoint.pending?.id === next.id) {
          delete checkpoint.pending;
          persist();
        }
        return unpack<T>(cached.result);
      }
      if (checkpoint.pending)
        requireImport(
          JSON.stringify(checkpoint.pending) === JSON.stringify(next),
          'checkpoint_request_changed',
        );
      if (!connectionChecked) {
        const connection = unpack<{
          space: { id: string };
          can_write: boolean;
          contract: { instance_origin: string };
        }>(callTool ? await callTool('valtally_connection', {}) : liveConnection).data;
        requireImport(
          connection.space?.id === plan.space_id &&
            connection.can_write &&
            connection.contract?.instance_origin === plan.instance_origin,
          'connection_mismatch',
        );
        connectionChecked = true;
      }
      checkpoint.pending = next;
      persist();
      if (!callTool) throw new NeedsRequest(next);
      const result = await callTool(next.tool, next.arguments);
      const decoded = unpack<T>(result);
      save(resultPath, { request: next, result });
      delete checkpoint.pending;
      persist();
      return decoded;
    };
    const headers = (etag?: string) => ({
      ...(etag ? { 'if-match': etag } : {}),
      'idempotency-key': `import-${hash.slice(0, 32)}-${sequence}`,
    });
    const balances = async (ids: string[], version?: string): Promise<Balance[]> => {
      const result = (
        await call<{ balances: Balance[] }>('getAccountBalances', {
          query: { account_ids: ids.join(',') },
        })
      ).data.balances;
      requireImport(
        result.length === ids.length &&
          new Set(result.map((item) => item.account_id)).size === ids.length &&
          new Set(result.map((item) => item.ledger_version)).size === 1 &&
          result.every(
            (item) =>
              ids.includes(item.account_id) &&
              (version === undefined || item.ledger_version === version),
          ),
        'balance_snapshot_mismatch',
      );
      return result;
    };
    const connection = (await call<{ space: { id: string }; can_write: boolean }>('connection', {}))
      .data;
    requireImport(
      connection.space?.id === plan.space_id && connection.can_write,
      'connection_mismatch',
    );
    const accountIds = [
      ...new Set(plan.bindings.filter((item) => item.kind === 'account').map((item) => item.id)),
    ];
    const initialBalances = await balances(accountIds);
    let version = initialBalances[0]!.ledger_version;
    const expectedBalances = new Map(initialBalances.map((item) => [item.account_id, item]));
    const verifiedResults: { result_id: string; operations_digest: string }[] = [];
    const verify = async (results: typeof verifiedResults) => {
      const checked = (
        await call<{
          verified: boolean;
          ledger_version: string;
          results: { result_id: string; verified: boolean; operations_digest: string }[];
        }>('verifyImportResults', { body: { ledger_version: version, results } })
      ).data;
      requireImport(
        checked.ledger_version === version &&
          checked.verified &&
          checked.results.length === results.length &&
          checked.results.every(
            (item, index) =>
              item.verified &&
              item.result_id === results[index]!.result_id &&
              item.operations_digest === results[index]!.operations_digest,
          ),
        'operation_mismatch',
      );
    };
    const files = [
      ...new Map(
        batches
          .flatMap((batch) => batch.files)
          .map((file) => [
            file.file_sha256,
            {
              ...file,
              row_count: file.source_row_count,
              record_start: undefined,
              source_row_count: undefined,
            },
          ]),
      ).values(),
    ].map((file, index) => ({ ...file, file_handle: `f${index + 1}` }));
    const session = (
      await call<{ session_id: string }>('createImportSession', {
        body: {
          files,
          bindings: plan.bindings.map(({ target_name: _name, ...item }) => {
            void _name;
            return item;
          }),
          accepted_warnings: plan.accepted_warnings,
        },
        confirmed: true,
        headers: headers(),
      })
    ).data;
    let verified = 0;
    for (const batch of batches) {
      // Each range has its own f1. Keep session context private to the checkpoint
      // until a row diagnostic needs it. Never change the wire request on replay.
      if (files.length > 1) {
        checkpoint.session_file_handle = files.find(
          (file) => file.file_sha256 === batch.files[0]!.file_sha256,
        )!.file_handle;
      }
      const expected = batch.candidates.map((candidate) => expectedOperation(plan, candidate));
      const affected = [
        ...new Set(expected.flatMap((operation) => operation.legs.map((leg) => leg.account_id))),
      ].sort();
      // Prove no unaccounted financial changes before preparing a new batch.
      const before = await balances(affected, version);
      for (const item of before) {
        const old = expectedBalances.get(item.account_id)!;
        requireImport(
          item.asset.id === old.asset.id &&
            canonicalDecimal(item.quantity) === canonicalDecimal(old.quantity),
          'balance_mismatch',
        );
      }
      let draft = await call<Draft>('createImportDraft', {
        body: { files: batch.files, session_id: session.session_id },
        confirmed: true,
        headers: headers(),
      });
      const params = { draft_id: draft.data.id };
      for (let offset = 0; offset < batch.candidates.length;) {
        const args = (rows: unknown[]) => ({
          params,
          body: { offset, candidates: rows },
          confirmed: true,
          headers: headers(draft.etag),
        });
        const rows = packCandidates(
          batch.candidates.slice(offset, offset + 200),
          (rows) => rpc(request('appendImportCandidates', args(rows))),
          plan.request_bytes,
        );
        draft = await call<Draft>('appendImportCandidates', args(rows));
        offset += rows.length;
        requireImport(draft.data.received_count === offset, 'append_count_mismatch');
      }
      draft = await call<Draft>('finalizeImportDraft', {
        params,
        body: {},
        confirmed: true,
        headers: headers(draft.etag),
      });
      if (draft.data.status !== 'ready') {
        const proposals: Proposal[] = [];
        let offset: number | null = 0;
        while (offset !== null) {
          const page: { proposals: Proposal[]; next_offset: number | null } = (
            await call<{ proposals: Proposal[]; next_offset: number | null }>(
              'listImportProposals',
              { params, query: { offset: String(offset) } },
            )
          ).data;
          requireImport(page.next_offset === null || page.next_offset > offset, 'repeated_offset');
          proposals.push(...page.proposals);
          offset = page.next_offset;
        }
        // The approved plan still pins the rejected ID. Do not retry it or
        // overwrite a manual correction with a cached session binding.
        const issue = proposals.find((p) => p.session_binding_issue)?.session_binding_issue;
        if (issue)
          throw new ImportToolError({
            code: 'invalid_category_id',
            file_handle: issue.file_handle,
            record: issue.record,
          });
        const decisions = proposals.map((proposal) => {
          const chosen = binding(
            plan,
            proposal.kind,
            proposal.source_name,
            proposal.source_currency,
            proposal.direction,
          );
          requireImport(
            proposal.warnings.every(
              (code) =>
                plan.accepted_warnings.includes(code) ||
                (code === 'destination_only_currency' &&
                  proposal.kind === 'account' &&
                  plan.bindings.some(
                    (item) =>
                      item.kind === 'asset' && item.source_name === proposal.source_currency,
                  )),
            ),
            'unapproved_warning',
          );
          return {
            proposal_id: proposal.id,
            decision: {
              kind: `existing_${proposal.kind}`,
              id: chosen.id,
              confirm_warnings: true,
              ...(proposal.kind === 'account' ? { opening: { mode: 'none' } } : {}),
            },
          };
        });
        for (let offset = 0; offset < decisions.length; offset += 200)
          draft = await call<Draft>('reviseImportDecisions', {
            params,
            body: { decisions: decisions.slice(offset, offset + 200) },
            confirmed: true,
            headers: headers(draft.etag),
          });
      }
      const preview = (
        await call<Preview>('previewImportPromotion', {
          params,
          body: { offset: 0 },
          headers: headers(draft.etag),
        })
      ).data;
      const consequences = [...preview.consequences];
      let next = preview.next_offset;
      while (next !== null) {
        const page = (
          await call<Preview>('previewImportPromotion', {
            preview_handle: preview.preview_handle,
            offset: next,
          })
        ).data;
        requireImport(page.next_offset === null || page.next_offset > next, 'repeated_offset');
        consequences.push(...page.consequences);
        next = page.next_offset;
      }
      requireImport(
        !preview.replay &&
          preview.entry_count === expected.length &&
          consequences.length === expected.length &&
          preview.warning_count ===
            batch.candidates.reduce((sum, row) => sum + row.warnings.length, 0),
        'preview_count_or_warning_mismatch',
      );
      for (const [index, operation] of expected.entries()) {
        const actual = consequences[index]!;
        requireImport(
          actual.kind === operation.kind &&
            actual.effective_date === operation.effective_date &&
            (actual.comment ?? '') === (operation.comment ?? '') &&
            (actual.merchant ?? '') === (operation.merchant ?? ''),
          'preview_operation_mismatch',
        );
        const legs = actual.postings
          .filter((item) => !item.system)
          .map((item) => ({
            account_id: item.account,
            asset: { id: item.asset_id },
            quantity: item.quantity,
          }));
        sameOperations([{ ...operation, legs }], [operation]);
        if (operation.category)
          requireImport(
            actual.postings.some(
              (item) => item.system && item.account.endsWith(`/${operation.category!.id}`),
            ),
            'preview_category_mismatch',
          );
      }
      if (verified === 0 && checkpoint.approved_handle !== preview.preview_handle) {
        checkpoint.status = 'awaiting_pilot';
        checkpoint.pilot_handle = preview.preview_handle;
        persist();
        const previewPath = join(directory, 'pilot-preview.json');
        if (!existsSync(previewPath))
          save(previewPath, { preview_handle: preview.preview_handle, consequences });
        return {
          status: 'awaiting_pilot',
          preview_handle: preview.preview_handle,
          preview_path: previewPath,
          count: expected.length,
        };
      }
      if (verified === 0) {
        const refreshed = (
          await call<{ unchanged: boolean; preview_handle: string }>('previewImportPromotion', {
            preview_handle: preview.preview_handle,
            refresh: true,
          })
        ).data;
        requireImport(
          refreshed.unchanged && refreshed.preview_handle === preview.preview_handle,
          'preview_changed',
        );
      }
      const committed = (
        await call<{ result_id: string; entry_count: number }>('commitImportPromotion', {
          preview_handle: preview.preview_handle,
          confirmed: true,
        })
      ).data;
      requireImport(
        typeof committed.result_id === 'string' && committed.entry_count === expected.length,
        'commit_count_mismatch',
      );
      version = String(BigInt(version) + BigInt(expected.length));
      for (const operation of expected)
        for (const leg of operation.legs) {
          const old = expectedBalances.get(leg.account_id)!;
          requireImport(old.asset.id === leg.asset.id, 'asset_mismatch');
          expectedBalances.set(leg.account_id, {
            ...old,
            quantity: addDecimal(old.quantity, leg.quantity),
          });
        }
      const after = await balances(affected, version);
      for (const item of after)
        requireImport(
          item.asset.id === expectedBalances.get(item.account_id)!.asset.id &&
            canonicalDecimal(item.quantity) === expectedBalances.get(item.account_id)!.quantity,
          'balance_mismatch',
        );
      const result = {
        result_id: committed.result_id,
        operations_digest: createHash('sha256')
          .update(JSON.stringify(expected.map(operationKey).sort()))
          .digest('hex'),
      };
      await verify([result]);
      verifiedResults.push(result);
      verified += expected.length;
      checkpoint.verified = verified;
      checkpoint.status = 'running';
      persist();
    }
    delete checkpoint.session_file_handle;
    for (let offset = 0; offset < verifiedResults.length; offset += 200)
      await verify(verifiedResults.slice(offset, offset + 200));
    const finalBalances = await balances(accountIds, version);
    for (const item of finalBalances) {
      const expected = expectedBalances.get(item.account_id)!;
      requireImport(
        item.asset.id === expected.asset.id &&
          canonicalDecimal(item.quantity) === canonicalDecimal(expected.quantity),
        'final_balance_mismatch',
      );
    }
    for (const target of plan.target_balances ?? []) {
      const actual = finalBalances.find((item) => item.account_id === target.account_id);
      requireImport(
        actual &&
          actual.asset.id === target.asset_id &&
          canonicalDecimal(actual.quantity) === canonicalDecimal(target.quantity),
        'target_balance_mismatch',
      );
    }
    checkpoint.status = 'completed';
    persist();
    return { status: 'completed', verified, ledger_version: version, accounts: accountIds.length };
  } catch (error) {
    if (checkpoint && error instanceof ImportToolError) {
      rememberError(checkpoint, error);
      save(checkpointPath, checkpoint);
    }
    if (error instanceof NeedsRequest) return { status: 'request', request: error.request };
    throw error;
  } finally {
    unlinkSync(lock);
  }
}
export function acceptResponse(directory: string, id: number, result: unknown): void {
  withLock(directory, () => {
    const path = join(directory, 'checkpoint.json'),
      checkpoint = json(path) as Checkpoint;
    requireImport(checkpoint.pending?.id === id, 'unexpected_response');
    try {
      unpack(result);
    } catch (error) {
      if (error instanceof ImportToolError) {
        rememberError(checkpoint, error);
        save(path, checkpoint);
      }
      throw error;
    }
    save(join(directory, `response-${id}.json`), { request: checkpoint.pending, result });
    delete checkpoint.pending;
    save(path, checkpoint);
  });
}
export function approvePilot(directory: string, handle: string): void {
  withLock(directory, () => {
    const path = join(directory, 'checkpoint.json'),
      checkpoint = json(path) as Checkpoint;
    requireImport(
      checkpoint.status === 'awaiting_pilot' && checkpoint.pilot_handle === handle,
      'pilot_confirmation_mismatch',
    );
    checkpoint.approved_handle = handle;
    checkpoint.status = 'running';
    save(path, checkpoint);
  });
}
async function main(scriptPath: string) {
  try {
    const [command, first, second, third] = process.argv.slice(2);
    let result: unknown;
    if (command === 'status' && first) {
      const path = join(first, 'checkpoint.json');
      const checkpoint = existsSync(path) ? (json(path) as Checkpoint) : undefined;
      result = {
        status: checkpoint?.status ?? 'uninitialized',
        verified: checkpoint?.verified ?? 0,
      };
    } else if (command === 'start' && first && second) {
      mkdirSync(second, { recursive: true, mode: 0o700 });
      const stat = lstatSync(second);
      requireImport(
        stat.isDirectory() && !stat.isSymbolicLink() && (stat.mode & 0o077) === 0,
        'private_checkpoint_required',
      );
      const prepared = prepareImport(resolve(first));
      const connection = unpack<{
        space: { id: string };
        can_write: boolean;
        contract: { instance_origin: string };
      }>(json(process.argv[process.argv.indexOf('--connection') + 1]!)).data;
      requireImport(
        connection.space?.id === prepared.plan.space_id &&
          connection.can_write &&
          connection.contract?.instance_origin === prepared.plan.instance_origin,
        'connection_mismatch',
      );
      const launch = acquireLock(second, 'launch.lock');
      try {
        let active = false;
        const workerLock = join(second, 'runner.lock');
        if (existsSync(workerLock)) {
          const pid = Number(readFileSync(workerLock, 'utf8'));
          requireImport(Number.isSafeInteger(pid) && pid > 0, 'invalid_runner_lock');
          try {
            process.kill(pid, 0);
            active = true;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
          }
        }
        if (active) {
          const state = json(join(second, 'checkpoint.json')) as Checkpoint;
          requireImport(state.plan_hash === prepared.hash, 'plan_changed');
          result = { status: 'running' };
        } else {
          const lock = acquireLock(second);
          unlinkSync(lock);
          for (const name of ['live-terminal.json', 'live-request.json']) {
            const path = join(second, name);
            if (existsSync(path)) unlinkSync(path);
          }
          const child = spawn(
            process.execPath,
            [scriptPath, 'serve', first, second, ...process.argv.slice(5)],
            { detached: true, stdio: 'ignore' },
          );
          child.unref();
          const deadline = Date.now() + 5000;
          while (
            !existsSync(join(second, 'runner.lock')) &&
            !existsSync(join(second, 'live-terminal.json'))
          ) {
            if (Date.now() >= deadline) throw new Error('runner_start_timeout');
            await delay(20);
          }
          result = { status: 'started' };
        }
      } finally {
        unlinkSync(launch);
      }
    } else if (command === 'publish' && first && second && third) {
      const pending = json(join(first, 'live-request.json')) as ToolRequest;
      requireImport(pending.id === Number(second), 'unexpected_response');
      save(join(first, `live-response-${pending.id}.json`), json(third));
      result = { status: 'published' };
    } else if (command === 'poll' && first) {
      const terminal = join(first, 'live-terminal.json'),
        pending = join(first, 'live-request.json');
      const deadline = Date.now() + 30000;
      while (true) {
        if (existsSync(terminal)) {
          result = json(terminal);
          break;
        }
        if (existsSync(pending)) {
          const request = json(pending) as ToolRequest;
          if (!existsSync(join(first, `live-response-${request.id}.json`))) {
            result = { status: 'request', request };
            break;
          }
        }
        if (Date.now() >= deadline) {
          result = { status: 'local_work' };
          break;
        }
        await delay(100);
      }
    } else if (command === 'serve' && first && second) {
      const directory = second;
      try {
        result = await runImport(
          first,
          directory,
          async (tool, args) => {
            // runImport writes pending before every callback except the connection
            // check. That check uses the freshly supplied client response.
            if (tool === 'valtally_connection')
              return json(process.argv[process.argv.indexOf('--connection') + 1]!);
            const checkpoint = json(join(directory, 'checkpoint.json')) as Checkpoint;
            const request = checkpoint.pending!;
            requireImport(
              request.tool === tool && JSON.stringify(request.arguments) === JSON.stringify(args),
              'checkpoint_request_changed',
            );
            save(join(directory, 'live-request.json'), request);
            const response = join(directory, `live-response-${request.id}.json`);
            const deadline = Date.now() + 120000;
            while (!existsSync(response)) {
              if (Date.now() >= deadline) throw new Error('relay_response_timeout');
              await delay(100);
            }
            const value = json(response);
            try {
              unpack(value);
            } catch (error) {
              unlinkSync(response);
              throw error;
            }
            return value;
          },
          process.argv.includes('--approved-plan'),
        );
      } catch (error) {
        result = blocked(error);
      }
      save(join(directory, 'live-terminal.json'), result);
    } else if (command === 'next' && first && second)
      result = await runImport(
        first,
        second,
        undefined,
        process.argv.includes('--approved-plan'),
        process.argv.includes('--connection')
          ? json(process.argv[process.argv.indexOf('--connection') + 1]!)
          : undefined,
      );
    else if (command === 'accept' && first && second && third) {
      acceptResponse(first, Number(second), json(third));
      result = { status: 'accepted' };
    } else if (command === 'approve-pilot' && first && second) {
      approvePilot(first, second);
      result = { status: 'approved' };
    } else
      throw new Error(
        'usage_next_plan_checkpoint_or_accept_checkpoint_id_response_or_approve_pilot_checkpoint_handle',
      );
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch (error) {
    process.stdout.write(JSON.stringify(blocked(error)) + '\n');
    process.exitCode = 1;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main(process.argv[1]);
}
