import { createHash, randomBytes } from 'node:crypto';
import {
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createServer, type Socket } from 'node:net';
import { PassThrough } from 'node:stream';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { isCreatePropertyObject } from './valtally/scripts/validators.js';

it('uses API code point limits for property names and categories', () => {
  const property = {
    name: 'x'.repeat(79) + '🏠',
    category: 'x'.repeat(39) + '🚗',
    icon: 'box',
    effective_date: '2020-01-01',
    quantity: '100',
    asset_id: '00000000-0000-4000-8000-000000000001',
  };
  expect(isCreatePropertyObject(property)).toBe(true);
  expect(isCreatePropertyObject({ ...property, name: property.name + 'x' })).toBe(false);
  expect(isCreatePropertyObject({ ...property, category: property.category + 'x' })).toBe(false);
});

const PACKAGE_DIRECTORY = fileURLToPath(new URL('./valtally/', import.meta.url));
const FILES = [
  'SKILL.md',
  'scripts/helper.ts',
  'scripts/http.ts',
  'scripts/io.ts',
  'scripts/protocol.ts',
  'scripts/receipts.ts',
  'scripts/validators.js',
  'scripts/easyfinance.ts',
  'scripts/easyfinance-limits.ts',
  'scripts/migration.ts',
  'scripts/import-runner.ts',
  'scripts/import-bridge.js',
  'scripts/import-data.ts',
  'scripts/structure.ts',
  'scripts/problem-details.ts',
  'references/commands.md',
  'references/deployment.md',
  'references/migration.md',
  'references/import-runner.md',
  'references/mcp.md',
  'references/source-assessment.md',
] as const;
const workspaces: string[] = [];

afterEach(async () => {
  await Promise.all(workspaces.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function packageFiles(directory = PACKAGE_DIRECTORY): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  await Promise.all(
    FILES.map(async (name) => {
      try {
        files.set(name, await readFile(join(directory, name), 'utf8'));
      } catch {
        // Absence is one validator result, not a raw filesystem diagnostic.
      }
    }),
  );
  return files;
}

function validatePackage(files: ReadonlyMap<string, string>): readonly string[] {
  const issues: string[] = [];
  const skill = files.get('SKILL.md');
  const helper = files.get('scripts/helper.ts');
  const reference = files.get('references/commands.md');
  if (skill === undefined) issues.push('missing_skill');
  if (helper === undefined) issues.push('missing_helper');
  if (reference === undefined) issues.push('missing_reference');
  if (skill === undefined || helper === undefined || reference === undefined) return issues;

  const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(skill);
  if (frontmatter === null) {
    issues.push('invalid_frontmatter');
  } else {
    const fields = Object.fromEntries(
      (frontmatter[1] ?? '').split('\n').map((line) => {
        const boundary = line.indexOf(':');
        return boundary < 0
          ? [line, '']
          : [line.slice(0, boundary).trim(), line.slice(boundary + 1).trim()];
      }),
    );
    if (fields['name'] !== 'valtally') issues.push('invalid_name');
    if (!fields['description']?.startsWith('Use when ')) issues.push('invalid_description');
  }

  for (const path of ['scripts/helper.ts', 'references/commands.md']) {
    if (!skill.includes(`](${path})`)) issues.push('missing_relative_link');
  }
  for (const command of [
    'status',
    'list-accounts',
    'get-account',
    'create-account',
    'get-account-balance',
    'preview-opening',
    'commit-opening',
    'cancel-preview',
    'list-categories',
    'create-category',
    'list-transactions',
    'preview-transaction',
    'commit-transaction',
    'list-transfers',
    'preview-transfer',
    'commit-transfer',
    'get-overview',
  ]) {
    if (!skill.includes(`\`${command}\``)) issues.push(`missing_guidance_${command}`);
  }
  if (
    !skill.includes('complete consequences') ||
    !skill.includes('explicit confirmation') ||
    !skill.includes('unchanged') ||
    !skill.includes('receipt handle')
  ) {
    issues.push('missing_opening_safety');
  }
  if (!skill.includes('correlation') || !skill.includes('retry')) {
    issues.push('missing_problem_recovery');
  }
  if (/\bcurl\b/i.test(skill) || /--token(?:\s|=)/.test(skill + helper)) {
    issues.push('secret_shortcut');
  }
  if (/process\.env\[[^\]]*(?:TOKEN|PAT)/i.test(helper)) issues.push('secret_environment');
  for (const name of [
    'scripts/helper.ts',
    'scripts/http.ts',
    'scripts/io.ts',
    'scripts/protocol.ts',
    'scripts/receipts.ts',
    'scripts/validators.js',
    'scripts/easyfinance.ts',
    'scripts/easyfinance-limits.ts',
    'scripts/migration.ts',
    'scripts/import-runner.ts',
    'scripts/import-bridge.js',
    'scripts/import-data.ts',
    'scripts/structure.ts',
    'scripts/problem-details.ts',
  ]) {
    const module = files.get(name);
    if (module === undefined) {
      issues.push('missing_local_module');
      continue;
    }
    for (const match of module.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
      const target = match[1] ?? '';
      if (
        !target.startsWith('node:') &&
        ![
          './easyfinance.ts',
          './easyfinance-limits.ts',
          './migration.ts',
          './import-data.ts',
          './structure.ts',
          './problem-details.ts',
          './http.ts',
          './io.ts',
          './protocol.ts',
          './receipts.ts',
          './validators.js',
        ].includes(target)
      )
        issues.push('external_import');
    }
  }
  return [...new Set(issues)].sort();
}

const STATIC_SKILL = `---
name: valtally
description: Use when working with accounts in one Valtally financial space.
---

Use Node 24 and [the helper](scripts/helper.ts). Read [command recovery](references/commands.md).
Run \`status\`, \`list-accounts\`, \`get-account\`, and \`create-account\`.
Run \`get-account-balance\`, \`preview-opening\`, \`commit-opening\`, and \`cancel-preview\`.
Run \`list-categories\`, \`create-category\`, \`list-transactions\`, \`preview-transaction\`, and \`commit-transaction\`.
Run \`list-transfers\`, \`preview-transfer\`, \`commit-transfer\`, and \`get-overview\`.
Show complete consequences, obtain explicit confirmation, and commit the unchanged command with its receipt handle.
Use the correlation identifier when recovery says to retry.
`;
const STATIC_HELPER = `import { readFile } from 'node:fs/promises';
void readFile;
`;
const STATIC_REFERENCE = 'Use stable command identifiers and bounded problem fields.\n';

function staticFiles(): Map<string, string> {
  return new Map([
    ['SKILL.md', STATIC_SKILL],
    ['scripts/helper.ts', STATIC_HELPER],
    ['scripts/http.ts', STATIC_HELPER],
    ['scripts/io.ts', STATIC_HELPER],
    ['scripts/protocol.ts', STATIC_HELPER],
    ['scripts/receipts.ts', STATIC_HELPER],
    ['scripts/validators.js', STATIC_HELPER],
    ['scripts/easyfinance.ts', STATIC_HELPER],
    ['scripts/easyfinance-limits.ts', STATIC_HELPER],
    ['scripts/migration.ts', STATIC_HELPER],
    ['scripts/structure.ts', STATIC_HELPER],
    ['scripts/problem-details.ts', STATIC_HELPER],
    ['scripts/import-runner.ts', STATIC_HELPER],
    ['scripts/import-bridge.js', STATIC_HELPER],
    ['scripts/import-data.ts', STATIC_HELPER],
    ['references/commands.md', STATIC_REFERENCE],
    ['references/migration.md', STATIC_REFERENCE],
  ]);
}

async function run(
  executable: string,
  arguments_: readonly string[],
  input?: Readonly<Record<string, unknown>>,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, arguments_, {
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    });
    if (input !== undefined) child.stdin?.end(`${JSON.stringify(input)}\n`);
    let stdout = '';
    let stderr = '';
    child.stdout?.setEncoding('utf8').on('data', (value: string) => (stdout += value));
    child.stderr?.setEncoding('utf8').on('data', (value: string) => (stderr += value));
    child.once('error', reject);
    child.once('close', (code) => resolve({ code, stdout, stderr }));
  });
}

describe('the installed-copy-shaped Valtally skill package', () => {
  it('has exactly one self-contained package location', async () => {
    const legacyPackage = fileURLToPath(new URL('../../agent/valtally/', import.meta.url));
    await expect(lstat(join(legacyPackage, 'SKILL.md'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('is complete, triggerable, self-contained, and free of credential shortcuts', async () => {
    expect(validatePackage(await packageFiles())).toEqual([]);
  });

  it.each([
    ['missing frontmatter', (files: Map<string, string>) => files.set('SKILL.md', '# Valtally\n')],
    ['missing helper', (files: Map<string, string>) => files.delete('scripts/helper.ts')],
    [
      'missing quota projection',
      (files: Map<string, string>) => files.delete('scripts/problem-details.ts'),
    ],
    [
      'quota projection external dependency',
      (files: Map<string, string>) =>
        files.set(
          'scripts/problem-details.ts',
          "import value from '../../internal.js';\nvoid value;\n",
        ),
    ],
    ['missing parser', (files: Map<string, string>) => files.delete('scripts/easyfinance.ts')],
    [
      'parser external dependency',
      (files: Map<string, string>) =>
        files.set('scripts/easyfinance.ts', "import value from 'csv-package';\nvoid value;\n"),
    ],
    ['missing reference', (files: Map<string, string>) => files.delete('references/commands.md')],
    [
      'direct shell shortcut',
      (files: Map<string, string>) => files.set('SKILL.md', `${STATIC_SKILL}\ncurl example\n`),
    ],
    [
      'credential argument shortcut',
      (files: Map<string, string>) =>
        files.set('scripts/helper.ts', `${STATIC_HELPER}\nconst shortcut = '--token ';\n`),
    ],
    [
      'credential environment shortcut',
      (files: Map<string, string>) =>
        files.set('scripts/helper.ts', `${STATIC_HELPER}\nprocess.env['PAT_TOKEN'];\n`),
    ],
    [
      'external dependency',
      (files: Map<string, string>) =>
        files.set('scripts/helper.ts', "import value from '../../internal.js';\nvoid value;\n"),
    ],
    [
      'missing command guidance',
      (files: Map<string, string>) =>
        files.set('SKILL.md', STATIC_SKILL.replace('`status`', 'status')),
    ],
    [
      'missing recovery guidance',
      (files: Map<string, string>) =>
        files.set('SKILL.md', STATIC_SKILL.replace('correlation', 'reference')),
    ],
  ] as const)('rejects %s', (_name, mutate) => {
    const files = staticFiles();
    expect(validatePackage(files)).toEqual([]);
    mutate(files);
    expect(validatePackage(files)).not.toEqual([]);
  });

  it('builds a deterministic versioned artifact and installs without following links or overwriting', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'valtally-install-'));
    workspaces.push(workspace);
    const packager = fileURLToPath(
      new URL('../../../scripts/package-runtime-skill.js', import.meta.url),
    );
    const artifact = join(workspace, 'runtime.json');
    const again = join(workspace, 'again.json');
    for (const output of [artifact, again]) {
      expect((await run(process.execPath, [packager, 'build', output])).code).toBe(0);
    }
    expect(await readFile(artifact, 'utf8')).toBe(await readFile(again, 'utf8'));
    const skills = join(workspace, 'skills');
    await mkdir(skills, { mode: 0o700 });
    expect((await run(process.execPath, [packager, 'install', artifact, skills])).code).toBe(0);
    const installedFiles = await packageFiles(join(skills, 'valtally'));
    expect(validatePackage(installedFiles)).toEqual([]);
    // Every relative documentation link must resolve in the standalone installed bundle.
    for (const [name, content] of installedFiles) {
      if (!name.endsWith('.md')) continue;
      for (const match of content.matchAll(/\]\(([^)]+)\)/g)) {
        const target = match[1]!;
        if (target.includes('://') || target.startsWith('#')) continue;
        const resolved = new URL(target, `file:///bundle/${name}`).pathname.slice(
          '/bundle/'.length,
        );
        expect(installedFiles.has(resolved), `${name} -> ${target}`).toBe(true);
      }
    }
    expect(
      (await run(process.execPath, [join(skills, 'valtally/scripts/helper.ts'), '--help'])).code,
    ).toBe(0);
    expect((await run(process.execPath, [packager, 'install', artifact, skills])).code).toBe(1);
    const link = join(workspace, 'link');
    await symlink(skills, link);
    expect((await run(process.execPath, [packager, 'install', artifact, link])).code).toBe(1);
    for (const target of [
      'references/commands.md#../../escape',
      'references/commands.md#valid#extra',
      '../commands.md#valid',
      'https://example.invalid/commands.md#valid',
    ]) {
      const rejected = JSON.parse(await readFile(artifact, 'utf8')) as {
        files: Record<string, { content: string; sha256: string }>;
      };
      const document = rejected.files['SKILL.md']!;
      document.content += `\n[Invalid link](${target})\n`;
      document.sha256 = createHash('sha256').update(document.content).digest('hex');
      const path = join(workspace, 'invalid-link.json');
      await writeFile(path, JSON.stringify(rejected));
      expect((await run(process.execPath, [packager, 'install', path, workspace])).code).toBe(1);
    }
    const hostile = JSON.parse(await readFile(artifact, 'utf8')) as {
      files: Record<string, { content: string; sha256: string }>;
    };
    hostile.files['../escaped'] = hostile.files['SKILL.md']!;
    const bad = join(workspace, 'bad.json');
    await writeFile(bad, JSON.stringify(hostile));
    expect((await run(process.execPath, [packager, 'install', bad, workspace])).code).toBe(1);
    expect(
      await lstat(join(workspace, 'escaped')).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
    delete hostile.files['../escaped'];
    hostile.files['SKILL.md']!.content += '\nchanged';
    await writeFile(bad, JSON.stringify(hostile));
    expect((await run(process.execPath, [packager, 'install', bad, workspace])).code).toBe(1);
    const artifactLink = join(workspace, 'artifact-link');
    await symlink(artifact, artifactLink);
    expect((await run(process.execPath, [packager, 'install', artifactLink, workspace])).code).toBe(
      1,
    );
    const attacked = join(workspace, 'attacked');
    await mkdir(attacked, { mode: 0o700 });
    await symlink(skills, join(attacked, 'valtally'));
    expect((await run(process.execPath, [packager, 'install', artifact, attacked])).code).toBe(1);
    const writable = join(workspace, 'writable');
    await mkdir(writable, { mode: 0o700 });
    await chmod(writable, 0o777);
    expect((await run(process.execPath, [packager, 'install', artifact, writable])).code).toBe(1);
  });

  it('executes from a copied temporary directory without checkout dependencies', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'valtally-skill-copy-'));
    workspaces.push(workspace);
    const copied = join(workspace, 'valtally');
    await cp(PACKAGE_DIRECTORY, copied, { dereference: true, recursive: true });

    const outcome = await run(process.execPath, [join(copied, 'scripts/helper.ts'), '--help']);
    expect(outcome.code).toBe(0);
    expect(outcome.stderr).toBe('');
    expect(JSON.parse(outcome.stdout) as unknown).toMatchObject({ ok: true, command: 'help' });
  });

  it('rejects replaceable private skill roots while allowing trusted sticky and private ancestors', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'valtally-install-ancestors-'));
    workspaces.push(workspace);
    await chmod(workspace, 0o755);
    const packager = fileURLToPath(
      new URL('../../../scripts/package-runtime-skill.js', import.meta.url),
    );
    const artifact = join(workspace, 'runtime.json');
    expect((await run(process.execPath, [packager, 'build', artifact])).code).toBe(0);
    for (const [mode, expected] of [
      [0o770, 1],
      [0o777, 1],
      [0o1777, 0],
      [0o700, 0],
    ] as const) {
      const ancestor = join(workspace, `parent-${mode}`);
      const root = join(ancestor, 'private-skills');
      await mkdir(ancestor);
      await chmod(ancestor, mode);
      await mkdir(root, { mode: 0o700 });
      expect((await run(process.execPath, [packager, 'install', artifact, root])).code).toBe(
        expected,
      );
      expect((await lstat(ancestor)).mode & 0o7777).toBe(mode);
      if (expected === 1)
        await expect(lstat(join(root, 'valtally'))).rejects.toMatchObject({ code: 'ENOENT' });
    }
  });

  it('returns a known journal result within its original budget when a delayed response is followed by a stalled ACK', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'valtally-ack-budget-'));
    workspaces.push(workspace);
    const packager = fileURLToPath(
      new URL('../../../scripts/package-runtime-skill.js', import.meta.url),
    );
    const artifact = join(workspace, 'runtime.json');
    expect((await run(process.execPath, [packager, 'build', artifact])).code).toBe(0);
    expect((await run(process.execPath, [packager, 'install', artifact, workspace])).code).toBe(0);
    const installedHelper = join(workspace, 'valtally/scripts/helper.ts');
    const socketPath = join(workspace, 'helper.sock');
    const sockets = new Set<Socket>();
    const commands: string[] = [];
    const timers: ReturnType<typeof setTimeout>[] = [];
    const success = { ok: true, data: { ledger_version: '1' } };
    const server = createServer({ allowHalfOpen: true }, (socket) => {
      sockets.add(socket);
      socket.once('error', () => undefined);
      socket.once('close', () => sockets.delete(socket));
      let text = '';
      socket.setEncoding('utf8');
      socket.on('data', (chunk: string) => {
        text += chunk;
      });
      socket.once('end', () => {
        const message = JSON.parse(text) as { command: string };
        commands.push(message.command);
        if (message.command === 'commit-transaction')
          timers.push(setTimeout(() => socket.end(`${JSON.stringify(success)}\n`), 4_000));
        // Acknowledgement deliberately never responds. This cannot change the
        // already known commit result or grant a second five-second allowance.
      });
    });
    try {
      await new Promise<void>((resolve) => server.listen(socketPath, resolve));
      await chmod(socketPath, 0o600);
      const started = performance.now();
      const result = await run(
        process.execPath,
        [installedHelper, 'commit-transaction', '--socket', socketPath],
        {
          command_id: '00000000-0000-4000-8000-000000000001',
          account_id: '00000000-0000-4000-8000-000000000002',
          category_id: '00000000-0000-4000-8000-000000000003',
          asset_id: '00000000-0000-4000-8000-000000000004',
          direction: 'expense',
          quantity: '1',
          effective_date: '2020-01-01',
          receipt_handle: 'x'.repeat(43),
        },
      );
      const elapsed = performance.now() - started;
      expect(commands).toEqual(['commit-transaction', 'ack-transaction-result']);
      expect(result.code).toBe(0);
      expect(result.stderr).toBe('');
      expect(JSON.parse(result.stdout)).toEqual(success);
      expect(elapsed).toBeLessThan(6_000);
    } finally {
      for (const timer of timers) clearTimeout(timer);
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 12_000);

  it.each([
    ['regular file', false],
    ['symbolic link', true],
  ] as const)('does not remove a %s replacement at shutdown', async (_name, symbolic) => {
    const workspace = await mkdtemp(join(tmpdir(), 'valtally-socket-replacement-'));
    workspaces.push(workspace);
    await chmod(workspace, 0o700);
    const socket = join(workspace, 'helper.sock');
    const tokenPath = join(workspace, 'token');
    await writeFile(tokenPath, 'synthetic-helper-token');
    const { open } = await import('node:fs/promises');
    const token = await open(tokenPath, 'r');
    const child = spawn(
      process.execPath,
      [
        join(PACKAGE_DIRECTORY, 'scripts/helper.ts'),
        'serve',
        '--base-url',
        'http://127.0.0.1:1',
        '--space-id',
        '00000000-0000-4000-8000-000000000000',
        '--socket',
        socket,
        '--token-fd',
        '3',
      ],
      { stdio: ['ignore', 'pipe', 'pipe', token.fd] },
    );
    let stdout = '';
    child.stdout?.setEncoding('utf8').on('data', (value: string) => (stdout += value));
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('helper readiness timed out')), 5_000);
        child.stdout?.on('data', () => {
          if (!stdout.includes('\n')) return;
          clearTimeout(timer);
          resolve();
        });
        child.once('error', reject);
        child.once('exit', () => reject(new Error('helper exited before readiness')));
      });
      await token.close();
      await rm(socket);
      const target = join(workspace, 'replacement-target');
      if (symbolic) {
        await writeFile(target, 'replacement marker');
        await symlink(target, socket);
      } else {
        await writeFile(socket, 'replacement marker');
      }
      child.kill('SIGTERM');
      await new Promise<void>((resolve, reject) => {
        child.once('close', () => resolve());
        child.once('error', reject);
      });
      const retained = await lstat(socket).then(
        (value) => ({ exists: true, regular: value.isFile(), symbolic: value.isSymbolicLink() }),
        () => ({ exists: false, regular: false, symbolic: false }),
      );
      expect(retained).toEqual({ exists: true, regular: !symbolic, symbolic });
    } finally {
      await token.close().catch(() => undefined);
      if (child.exitCode === null) child.kill('SIGTERM');
    }
  });
});

describe('helper protocol and secret-memory primitives', () => {
  it('binds random handles to one process, space and exact command and erases receipts on lifecycle changes', async () => {
    const { PreviewReceiptStore } = await import('./valtally/scripts/helper.ts');
    const id = '00000000-0000-4000-8000-000000000001';
    const command = {
      command_id: id,
      account_id: id,
      asset_id: id,
      quantity: '1',
      effective_date: '2000-01-01',
    };
    const store = new PreviewReceiptStore(id);
    const otherActor = new PreviewReceiptStore(id);
    const otherSpace = new PreviewReceiptStore('00000000-0000-4000-8000-000000000002');
    const raw = `vlt_opening_preview_1.synthetic.${'x'.repeat(43)}`;
    const expires = new Date(Date.now() + 1000).toISOString();
    const handles = Array.from({ length: 16 }, () => store.store(command, raw, expires));
    expect(
      new Set(handles).size === 16 && handles.every((h) => /^[A-Za-z0-9_-]{43}$/.test(h)),
    ).toBe(true);
    const handle = handles[0]!;
    expect(() => otherActor.resolve(handle, command)).toThrow('receipt_handle_unknown');
    expect(() => otherSpace.resolve(handle, command)).toThrow('receipt_handle_unknown');
    expect(() => store.resolve(handle, { ...command, quantity: '2' })).toThrow(
      'receipt_binding_changed',
    );
    expect(() =>
      store.resolve(handle, { ...command, command_id: '00000000-0000-4000-8000-000000000003' }),
    ).toThrow('receipt_binding_changed');
    expect(() => store.acknowledge(handle, command)).toThrow('receipt_result_unavailable');
    const retained = store.resolve(handle, command);
    retained.attempted = true;
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 2000);
    try {
      expect(() => store.resolve(handles[1]!, command)).toThrow('receipt_handle_expired');
      expect(store.resolve(handle, command) === retained).toBe(true);
      retained.committed = true;
      store.acknowledge(handle, command);
      expect(
        retained.receipt.every((byte) => byte === 0) &&
          retained.binding.every((byte) => byte === 0),
      ).toBe(true);
      expect(() => store.resolve(handle, command)).toThrow('receipt_handle_unknown');
    } finally {
      vi.restoreAllMocks();
      store.wipeAll();
    }
    const cancelled = store.store(command, raw, new Date(Date.now() + 1000).toISOString());
    const cancelledValue = store.resolve(cancelled, command);
    store.cancel(cancelled);
    expect(cancelledValue.receipt.every((byte) => byte === 0)).toBe(true);
    const stopped = store.store(command, raw, new Date(Date.now() + 1000).toISOString());
    const stoppedValue = store.resolve(stopped, command);
    store.wipeAll();
    expect(stoppedValue.receipt.every((byte) => byte === 0)).toBe(true);
    expect(() => store.resolve(stopped, command)).toThrow('receipt_handle_unknown');
  });

  it('projects only command-specific safe problem pointers', async () => {
    const helper = await import('./valtally/scripts/helper.js');
    const body = {
      code: 'invalid_request',
      correlation_id: '00000000-0000-4000-8000-000000000000',
      errors: [
        { pointer: '/name' },
        { pointer: '/account_type' },
        { pointer: '/accounting_role' },
        { pointer: '/cursor' },
        { pointer: '/limit' },
        { pointer: '/password' },
        { pointer: '/asset_policy/asset/id' },
        { pointer: '/asset_policy/asset/code' },
      ],
    };
    const status = helper.projectProblem(422, body, []);
    const list = helper.projectProblem(422, body, ['/cursor', '/limit']);
    const create = helper.projectProblem(422, body, [
      '/name',
      '/account_type',
      '/accounting_role',
      '/asset_policy/asset/id',
    ]);
    expect(status).toMatchObject({ error: { field_pointers: [] } });
    expect(list).toMatchObject({ error: { field_pointers: ['/cursor', '/limit'] } });
    expect(create).toMatchObject({
      error: {
        field_pointers: ['/name', '/account_type', '/accounting_role', '/asset_policy/asset/id'],
      },
    });
  });

  it('rejects a relative socket and direct credential argument with bounded JSON only', async () => {
    for (const arguments_ of [
      ['status', '--socket', 'relative.sock'],
      ['status', '--socket', '/tmp/example.sock', '--token', 'unexpected'],
    ]) {
      const outcome = await run(process.execPath, [
        join(PACKAGE_DIRECTORY, 'scripts/helper.ts'),
        ...arguments_,
      ]);
      expect(outcome.code).toBe(1);
      expect(outcome.stderr).toBe('');
      expect(outcome.stdout.length).toBeLessThanOrEqual(512);
      const result = JSON.parse(outcome.stdout) as {
        readonly ok?: unknown;
        readonly error?: { readonly code?: unknown };
      };
      expect(result.ok).toBe(false);
      expect(typeof result.error?.code).toBe('string');
    }
  });

  it('rejects unsafe socket parents and non-socket targets without touching them', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'valtally-helper-safety-'));
    workspaces.push(workspace);
    const parent = join(workspace, 'socket-parent');
    await mkdir(parent);
    await chmod(parent, 0o755);
    const socket = join(parent, 'helper.sock');

    const unsafeParent = await run(process.execPath, [
      join(PACKAGE_DIRECTORY, 'scripts/helper.ts'),
      'status',
      '--socket',
      socket,
    ]);
    expect(unsafeParent.code).toBe(1);
    expect(JSON.parse(unsafeParent.stdout) as unknown).toMatchObject({
      ok: false,
      error: { code: 'unsafe_socket_parent' },
    });

    await chmod(parent, 0o700);
    const regularFile = join(parent, 'regular-file');
    await writeFile(regularFile, 'synthetic file marker');
    const regularOutcome = await run(process.execPath, [
      join(PACKAGE_DIRECTORY, 'scripts/helper.ts'),
      'status',
      '--socket',
      regularFile,
    ]);
    expect(regularOutcome.code).toBe(1);
    expect(JSON.parse(regularOutcome.stdout) as unknown).toMatchObject({
      ok: false,
      error: { code: 'unsafe_socket_path' },
    });
    expect((await lstat(regularFile)).isFile()).toBe(true);

    const link = join(parent, 'link');
    await symlink(regularFile, link);
    const linkOutcome = await run(process.execPath, [
      join(PACKAGE_DIRECTORY, 'scripts/helper.ts'),
      'status',
      '--socket',
      link,
    ]);
    expect(linkOutcome.code).toBe(1);
    expect(JSON.parse(linkOutcome.stdout) as unknown).toMatchObject({
      ok: false,
      error: { code: 'unsafe_socket_path' },
    });
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
  });

  it('rejects oversized, multiple, trailing, and unknown protocol input', async () => {
    const helper = await import('./valtally/scripts/helper.js');
    for (const input of [
      Buffer.alloc(20_000, 1),
      Buffer.from('{}\n{}\n'),
      Buffer.from('{}\n '),
      Buffer.from('{"command":"unknown"}\n'),
      Buffer.from('{"command":"status","extra":true}\n'),
      Buffer.from(
        '{"command":"list-categories","account_id":"00000000-0000-4000-8000-000000000001"}\n',
      ),
      Buffer.from('{"command":"list-transactions","account_id":"not-an-identifier"}\n'),
    ]) {
      expect(helper.decodeProtocol(input)).toMatchObject({ ok: false });
    }
    expect(
      helper.decodeProtocol(
        Buffer.from(
          '{"command":"list-transactions","account_id":"00000000-0000-4000-8000-000000000001","limit":1}\n',
        ),
      ),
    ).toEqual({
      ok: true,
      message: {
        command: 'list-transactions',
        account_id: '00000000-0000-4000-8000-000000000001',
        limit: 1,
      },
    });
    expect(
      helper.decodeProtocol(
        Buffer.from(
          '{"command":"preview-transfer","command_id":"00000000-0000-4000-8000-000000000001","source_account_id":"00000000-0000-4000-8000-000000000002","destination_account_id":"00000000-0000-4000-8000-000000000003","source_asset_id":"00000000-0000-4000-8000-000000000004","source_quantity":"1","destination_asset_id":"00000000-0000-4000-8000-000000000005","destination_quantity":"2","effective_date":"2026-09-06"}\n',
        ),
      ),
    ).toMatchObject({ ok: true, message: { command: 'preview-transfer' } });
  });

  it('times out a client input stream that never terminates', async () => {
    const helper = await import('./valtally/scripts/helper.js');
    const input = new PassThrough();
    await expect(helper.readStandardInput(input, 10)).rejects.toMatchObject({
      code: 'input_timeout',
    });
    input.destroy();
  });

  it('wipes an unexpected secret buffer before exposing only boolean and length diagnostics', async () => {
    const helper = await import('./valtally/scripts/helper.js');
    const candidate = randomBytes(48);
    const length = candidate.length;
    let rejected = false;
    try {
      await helper.withWipedBuffer(candidate, () => {
        throw new Error('synthetic failure');
      });
    } catch {
      rejected = true;
    }
    const wiped = candidate.every((value) => value === 0);
    expect({ length, rejected, wiped }).toEqual({ length: 48, rejected: true, wiped: true });
  });

  it('closes the inherited token descriptor before readiness and on read failure', async () => {
    const helper = await import('./valtally/scripts/helper.js');
    const workspace = await mkdtemp(join(tmpdir(), 'valtally-token-fd-'));
    workspaces.push(workspace);
    const tokenPath = join(workspace, 'token');
    await writeFile(tokenPath, 'bounded-secret');
    const { open } = await import('node:fs/promises');
    const descriptor = await open(tokenPath, 'r');
    const result = helper.readSecretAndClose(descriptor.fd);
    expect(result.length).toBe(14);
    let closed = false;
    try {
      await descriptor.read(Buffer.alloc(1), 0, 1, 0);
    } catch {
      closed = true;
    } finally {
      await descriptor.close().catch(() => undefined);
    }
    expect(closed).toBe(true);

    const directory = await open(workspace, 'r');
    let failureCode = '';
    try {
      helper.readSecretAndClose(directory.fd);
    } catch (error) {
      failureCode = error instanceof Error ? error.message : '';
    }
    expect(failureCode).toBe('token_read_failed');
    await directory.close().catch(() => undefined);
  });
});

it('validates exact property estimates, calendar dates and isolated helper envelopes', async () => {
  const { decodeProtocol } = await import('./valtally/scripts/helper.ts');
  const id = '10000000-0000-4000-8000-000000000001';
  const decode = (message: unknown) =>
    decodeProtocol(Buffer.from(JSON.stringify(message) + '\n')).ok;
  const command = { command: 'set-property-valuation', object_id: id, command_id: id };
  const body = { expected_version: 1, effective_date: '2024-02-29', quantity: '0' };
  expect(decode({ ...command, body })).toBe(true);
  expect(decode({ ...command, body: { ...body, quantity: 0 } })).toBe(false);
  expect(decode({ ...command, body: { ...body, effective_date: '2025-02-29' } })).toBe(false);
  expect(decode({ ...command, body: { ...body, account_id: id } })).toBe(false);
  const list = {
    command: 'list-property-valuations',
    object_id: id,
    cursor: '2024-02-29',
    limit: 100,
  };
  expect(decode(list)).toBe(true);
  expect(decode({ ...list, limit: 101 })).toBe(false);
  expect(decode({ command: 'list-property-objects', space_id: id })).toBe(false);
  expect(decode({ command: 'get-property-owners', object_id: id })).toBe(true);
  const owners = { ...command, command: 'set-property-owners' };
  expect(decode({ ...owners, body: { expected_version: 1, person_ids: [] } })).toBe(true);
  expect(decode({ ...owners, body: { expected_version: 1, person_ids: [id, id] } })).toBe(false);
});

it('validates correction/history envelopes and binds exact normalized corrections in the local receipt store', async () => {
  const helper = await import('./valtally/scripts/helper.ts');
  const id = '10000000-0000-4000-8000-000000000001';
  const decode = (value: unknown) =>
    helper.decodeProtocol(Buffer.from(JSON.stringify(value) + '\n'));
  const command = {
    command: 'preview-correction',
    command_id: id,
    correction: {
      entry_id: id,
      expected_revision_id: id,
      action: 'edit',
      transaction: {
        direction: 'expense',
        account_id: id,
        category_id: id,
        amount: { asset_id: id, quantity: '1.23' },
        effective_date: '2020-01-01',
        tags: [' exact, name '],
      },
    },
  };
  const result = decode(command);
  expect(result.ok).toBe(true);
  if (!result.ok || result.message.command !== 'preview-correction')
    throw new Error('synthetic correction protocol');
  expect(
    decode({ ...command, correction: { ...command.correction, restore_revision_id: id } }).ok,
  ).toBe(false);
  expect(
    decode({
      ...command,
      correction: {
        ...command.correction,
        transaction: {
          ...command.correction.transaction,
          amount: { asset_id: id, quantity: 1.23 },
        },
      },
    }).ok,
  ).toBe(false);
  expect(decode({ command: 'list-history', entry_id: id, limit: 20 }).ok).toBe(true);
  expect(decode({ command: 'list-history', entry_id: id, limit: 21 }).ok).toBe(false);
  const message = result.message;
  const store = new helper.PreviewReceiptStore(id);
  const raw = 'vlt_correction_preview_1.a.' + 'a'.repeat(43);
  const handle = store.store(result.message, raw, new Date(Date.now() + 60000).toISOString());
  expect(store.resolve(handle, message).receipt.toString()).toBe(raw);
  expect(() =>
    store.resolve(handle, {
      ...message,
      correction: {
        ...message.correction,
        expected_revision_id: '20000000-0000-4000-8000-000000000002',
      },
    }),
  ).toThrow();
  store.cancel(handle);
});

it('accepts bounded explicit personal-setup commands and rejects identity mutation fields', async () => {
  const helper = await import('./valtally/scripts/helper.js');
  const id = '30000000-0000-4000-8000-000000000001';
  const decode = (value: unknown) =>
    helper.decodeProtocol(Buffer.from(JSON.stringify(value) + '\n'));
  const label = {
    command: 'set-asset-presentation',
    command_id: id,
    asset_id: id,
    expected_version: 1,
    display_name: 'Travel unit',
    short_designation: ' ₽ ',
  };
  expect(decode(label)).toMatchObject({ ok: true, message: label });
  expect(decode({ ...label, code: 'USD' })).toMatchObject({ ok: false });
  expect(decode({ ...label, expected_version: 0 })).toMatchObject({ ok: false });
  expect(
    decode({
      command: 'set-account-archived',
      command_id: id,
      account_id: id,
      expected_version: 1,
      archived: true,
    }),
  ).toMatchObject({ ok: true });
  expect(
    decode({ command: 'list-entry-choices', kind: 'tag', search: ' exact, name ', limit: 10 }),
  ).toMatchObject({ ok: true });
  expect(decode({ command: 'list-entry-choices', kind: 'tag', limit: 201 })).toMatchObject({
    ok: false,
  });
  expect(decode({ command: 'list-assets', limit: 10 })).toMatchObject({ ok: true });
  expect(decode({ command: 'get-currency-catalog' })).toMatchObject({ ok: true });
  expect(decode({ command: 'get-currency-catalog', code: 'USD' })).toMatchObject({ ok: false });
  for (const command of ['set-category', 'set-tag']) {
    const update = {
      command,
      command_id: id,
      resource_id: id,
      expected_version: 1,
      name: 'Synthetic reference',
      archived: true,
    };
    expect(decode(update)).toMatchObject({ ok: true });
    expect(decode({ ...update, direction: 'income' })).toMatchObject({ ok: false });
    expect(decode({ ...update, expected_version: 0 })).toMatchObject({ ok: false });
  }
  const organization = {
    command: 'set-account-organization',
    command_id: id,
    account_id: id,
    expected_version: 1,
    name: 'Travel wallet',
    group_name: 'Trips',
    favorite: true,
  };
  expect(decode(organization)).toMatchObject({ ok: true });
  expect(decode({ ...organization, wallet_id: null, asset_id: id })).toMatchObject({ ok: true });
  expect(
    decode({
      ...organization,
      asset: {
        code: 'USD',
        kind: 'fiat',
        decimal_places: 2,
        display_precision: 2,
        network: null,
        contract_address: null,
      },
    }),
  ).toMatchObject({ ok: true });
  expect(decode({ ...organization, asset_id: id, asset: { id } })).toMatchObject({ ok: false });
  expect(decode({ command: 'get-account-editability', account_id: id })).toMatchObject({
    ok: true,
  });
  expect(
    decode({ command: 'get-account-editability', account_id: id, owner_id: id }),
  ).toMatchObject({ ok: false });
  expect(
    decode({
      command: 'delete-unused-account',
      command_id: id,
      account_id: id,
      expected_version: 1,
    }),
  ).toMatchObject({ ok: true });
  expect(
    decode({
      command: 'delete-unused-account',
      command_id: id,
      account_id: id,
      expected_version: 0,
    }),
  ).toMatchObject({ ok: false });
  expect(decode({ ...organization, accounting_role: 'liability' })).toMatchObject({ ok: false });
  expect(decode({ ...organization, group_name: ' ' })).toMatchObject({ ok: false });
  expect(decode({ ...organization, favorite: 'true' })).toMatchObject({ ok: false });
  expect(
    decode({ command: 'list-accounts', search: 'Travel', group_name: 'Trips', favorite: true }),
  ).toMatchObject({ ok: true });
});

it('validates exact report/export selections and requires a financial version on continuation', async () => {
  const helper = await import('./valtally/scripts/helper.ts');
  const id = '10000000-0000-4000-8000-000000000001';
  const decode = (value: unknown) =>
    helper.decodeProtocol(Buffer.from(JSON.stringify(value) + '\n'));
  expect(decode({ command: 'get-report-tag-expenses' }).ok).toBe(true);
  expect(
    decode({ command: 'get-report-tag-expenses', report_valuation_snapshot: '0'.repeat(64) }).ok,
  ).toBe(true);
  expect(
    decode({ command: 'get-report-tag-expenses', report_valuation_snapshot: 'invalid' }).ok,
  ).toBe(false);
  expect(
    decode({
      command: 'get-report-tag-expenses',
      tag_cursor: id,
      tag_snapshot: '0'.repeat(64),
    }).ok,
  ).toBe(true);
  expect(decode({ command: 'get-report-tag-expenses', tag_cursor: id }).ok).toBe(false);
  expect(decode({ command: 'get-report-tag-expenses', tag_cursor: 'invalid' }).ok).toBe(false);
  expect(decode({ command: 'list-journal', report_tag_id: id, report_untagged: true }).ok).toBe(
    true,
  );
  expect(decode({ command: 'list-journal', report_tag_id: 'invalid' }).ok).toBe(false);
  expect(decode({ command: 'export-journal', report_untagged: true }).ok).toBe(false);
  expect(
    decode({
      command: 'get-report-operations',
      report_other: true,
      report_other_snapshot: '0'.repeat(64),
      kind: 'expense',
      limit: 8,
      order: 'desc',
    }).ok,
  ).toBe(true);
  expect(decode({ command: 'get-report-operations', limit: 51 }).ok).toBe(false);
  expect(
    decode({ command: 'get-report-operations', report_valuation_snapshot: '0'.repeat(64) }).ok,
  ).toBe(true);
  expect(
    decode({ command: 'get-report-operations', report_valuation_snapshot: 'invalid' }).ok,
  ).toBe(false);
  expect(decode({ command: 'get-report-operations', report_other: true }).ok).toBe(false);
  expect(decode({ command: 'get-report-operations', cursor: `3~2020-01-01~${id}` }).ok).toBe(false);
  expect(
    decode({
      command: 'get-period-report',
      asset_id: id,
      group: 'months',
      category_id: id,
      tag_id: id,
    }).ok,
  ).toBe(true);
  expect(
    decode({ command: 'get-period-report', asset_id: id, group: 'months', tag_id: 'invalid' }).ok,
  ).toBe(false);
  expect(
    decode({ command: 'get-period-report', asset_id: id, group: 'months', from: '2020-01-01' }).ok,
  ).toBe(true);
  expect(
    decode({
      command: 'get-period-report',
      asset_id: id,
      group: 'months',
      cursor: '2020-01',
      ledger_version: '9007199254740993',
    }).ok,
  ).toBe(true);
  expect(
    decode({
      command: 'get-period-report',
      asset_id: id,
      group: 'months',
      cursor: '2020-13',
      ledger_version: '1',
    }).ok,
  ).toBe(false);
  expect(
    decode({ command: 'get-period-report', asset_id: id, group: 'months', cursor: '2020-01' }).ok,
  ).toBe(false);
  expect(
    decode({
      command: 'export-journal',
      asset_id: id,
      cursor: `2020-01-01:${id}`,
      ledger_version: '2',
      selection_version: 'a'.repeat(64),
      limit: 50,
    }).ok,
  ).toBe(true);
  expect(decode({ command: 'export-journal', cursor: `2020-01-01:${id}` }).ok).toBe(false);
  expect(decode({ command: 'export-journal', summary_cursor: id }).ok).toBe(false);
  for (const limit of [25, 50, 100, 200])
    expect(decode({ command: 'list-journal', limit }).ok).toBe(true);
  for (const limit of [51, 100, 200])
    expect(decode({ command: 'export-journal', limit }).ok).toBe(false);
  expect(decode({ command: 'export-journal', limit: 50 }).ok).toBe(true);
  expect(decode({ command: 'list-journal', limit: 201 }).ok).toBe(false);
  expect(decode({ command: 'list-journal', value_summary: true }).ok).toBe(true);
  expect(decode({ command: 'list-journal', value_summary: false }).ok).toBe(true);
  expect(decode({ command: 'list-journal', value_summary: 'true' }).ok).toBe(false);
  expect(decode({ command: 'export-journal', value_summary: true }).ok).toBe(false);
  for (const cursor of [{ cursor: `2020-01-01:${id}` }, { summary_cursor: id }]) {
    expect(decode({ command: 'list-journal', ...cursor }).ok).toBe(false);
    expect(
      decode({
        command: 'list-journal',
        ...cursor,
        ledger_version: '2',
        selection_version: 'a'.repeat(64),
      }).ok,
    ).toBe(true);
  }
  expect(decode({ command: 'export-journal', ledger_version: 2 }).ok).toBe(false);
});

it('starts the installed helper with a pinned migration profile and stages only its normalized manifest', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'vlt-migration-'));
  workspaces.push(workspace);
  const packager = fileURLToPath(
    new URL('../../../scripts/package-runtime-skill.js', import.meta.url),
  );
  const artifact = join(workspace, 'runtime.json');
  expect((await run(process.execPath, [packager, 'build', artifact])).code).toBe(0);
  expect((await run(process.execPath, [packager, 'install', artifact, workspace])).code).toBe(0);
  const helper = join(workspace, 'valtally/scripts/helper.ts');
  const source = join(workspace, 'selected.csv'),
    profile = join(workspace, 'profile.json'),
    tokenPath = join(workspace, 'token'),
    socket = join(workspace, 'h.sock');
  await writeFile(
    source,
    'Date,Account,Currency,Amount,Category\n2024-02-29,Lunar,EUR,-1.23,Food\n',
  );
  await writeFile(
    profile,
    JSON.stringify({
      version: 1,
      source: 'synthetic',
      delimiter: ',',
      date_format: 'ymd',
      decimal_separator: '.',
      amount_sign: 'negative-expense',
      columns: {
        date: 'Date',
        account: 'Account',
        currency: 'Currency',
        amount: 'Amount',
        category: 'Category',
      },
    }),
  );
  await writeFile(tokenPath, 'synthetic-helper-token', { mode: 0o600 });
  const { open } = await import('node:fs/promises');
  const token = await open(tokenPath, 'r');
  const { createServer: createHttpServer } = await import('node:http');
  let manifest: unknown;
  const server = createHttpServer((request, response) => {
    let body = '';
    request.setEncoding('utf8').on('data', (chunk: string) => {
      body += chunk;
    });
    request.on('end', () => {
      manifest = JSON.parse(body) as unknown;
      response.writeHead(201, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ id: '00000000-0000-4000-8000-000000000001' }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string')
    throw new Error('synthetic listener unavailable');
  const child = spawn(
    process.execPath,
    [
      helper,
      'serve',
      '--base-url',
      `http://127.0.0.1:${address.port}`,
      '--space-id',
      '00000000-0000-4000-8000-000000000002',
      '--socket',
      socket,
      '--token-fd',
      '3',
      '--sources',
      JSON.stringify([source]),
      '--source-profile',
      profile,
    ],
    { cwd: workspace, stdio: ['ignore', 'pipe', 'pipe', token.fd] },
  );
  let output = '',
    stderr = '';
  child.stdout?.setEncoding('utf8').on('data', (value: string) => {
    output += value;
  });
  child.stderr?.setEncoding('utf8').on('data', (value: string) => {
    stderr += value;
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('synthetic migration helper readiness timeout')),
        5000,
      );
      child.stdout?.on('data', () => {
        if (output.includes('\n')) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.once('error', () => {
        clearTimeout(timer);
        reject(new Error('synthetic helper startup failed'));
      });
      child.once('exit', () => {
        clearTimeout(timer);
        reject(new Error('synthetic helper exited'));
      });
    });
    await token.close();
    const analysis = await run(process.execPath, [
      helper,
      'source-candidates',
      '--socket',
      socket,
      '--file-handle',
      'f1',
    ]);
    expect(analysis.code).toBe(0);
    expect(JSON.parse(analysis.stdout)).toMatchObject({
      ok: true,
      data: {
        profile: 'migration.synthetic.v1',
        items: [{ source_quantity: '1.23', operation: 'expense' }],
      },
    });
    // Later filesystem edits cannot change the session's authorized interpretation.
    await writeFile(profile, '{}');
    await writeFile(source, 'changed');
    const staged = await run(process.execPath, [helper, 'create-import', '--socket', socket], {
      command_id: '00000000-0000-4000-8000-000000000003',
    });
    expect(staged.code).toBe(0);
    expect(manifest).toMatchObject({
      files: [
        {
          row_count: 1,
          adapter_version: 'migration.synthetic.v1',
        },
      ],
    });
    const received = manifest as { files: { profile_sha256: string }[] };
    expect(received.files[0]?.profile_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(
      output.includes('synthetic-helper-token') || stderr.includes('synthetic-helper-token'),
    ).toBe(false);
    expect((await run(process.execPath, [helper, 'stop', '--socket', socket])).code).toBe(0);
  } finally {
    if (child.exitCode === null) {
      const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
      child.kill('SIGTERM');
      await closed;
    }
    await token.close().catch(() => undefined);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it('validates watch-only structure commands and rejects full card numbers and secret fields', async () => {
  const helper = await import('./valtally/scripts/helper.ts');
  const id = '10000000-0000-4000-8000-000000000001';
  const decode = (v: unknown) => helper.decodeProtocol(Buffer.from(JSON.stringify(v) + '\n'));
  const value = {
    command: 'set-wallet-reference',
    resource_id: id,
    command_id: id,
    configuration: {
      expected_version: 0,
      name: 'Synthetic card',
      kind: 'card',
      wallet_id: id,
      network: null,
      address: null,
      last_four: '1234',
      archived: false,
    },
  };
  expect(decode(value).ok).toBe(true);
  expect(
    decode({ ...value, configuration: { ...value.configuration, last_four: '1234567890123456' } })
      .ok,
  ).toBe(false);
  expect(
    decode({ ...value, configuration: { ...value.configuration, private_key: 'synthetic' } }).ok,
  ).toBe(false);
  expect(
    decode({
      command: 'list-service-providers',
      search: 'Revolut',
      cursor: 'custom.' + id,
      limit: 30,
    }).ok,
  ).toBe(true);
  expect(decode({ command: 'list-service-providers', search: '\u0000' }).ok).toBe(false);
  expect(
    decode({
      command: 'set-custom-service-provider',
      resource_id: id,
      command_id: id,
      configuration: {
        expected_version: 0,
        name: 'Synthetic provider',
        kind: 'bank',
        archived: false,
      },
    }).ok,
  ).toBe(true);
  expect(decode({ command: 'list-services', limit: 200 }).ok).toBe(true);
  expect(decode({ command: 'list-services', limit: 201 }).ok).toBe(false);
  expect(decode({ command: 'get-wallet', resource_id: id }).ok).toBe(true);
});

it('routes household commands and binds optional transfer fields to the helper receipt', async () => {
  const helper = await import('./valtally/scripts/helper.ts');
  const { structureRequest } = await import('./valtally/scripts/structure.ts');
  const id = '10000000-0000-4000-8000-000000000001',
    option = '20000000-0000-4000-8000-000000000002';
  const decode = (v: unknown) => helper.decodeProtocol(Buffer.from(JSON.stringify(v) + '\n'));
  for (const command of ['get-household', 'get-account-owners', 'get-wallet-owners'])
    expect(
      decode({ command, ...(command === 'get-household' ? {} : { resource_id: id }) }).ok,
    ).toBe(true);
  for (const command of ['set-account-owners', 'set-wallet-owners'])
    expect(
      decode({
        command,
        resource_id: id,
        command_id: id,
        configuration: { expected_version: 1, person_ids: [option] },
      }).ok,
    ).toBe(true);
  expect(
    structureRequest({
      command: 'set-account-owners',
      resource_id: id,
      command_id: id,
      configuration: { expected_version: 1, person_ids: [option] },
    }),
  ).toMatchObject({ method: 'POST', path: `/accounts/${id}/owners` });
  const command = {
    command: 'preview-transfer' as const,
    command_id: id,
    source_account_id: id,
    destination_account_id: option,
    source_asset_id: id,
    source_quantity: '1',
    destination_asset_id: id,
    destination_quantity: '1',
    effective_date: '2020-01-01',
    participant_id: id,
    custom_fields: [{ field_id: id, option_id: option }],
  };
  expect(decode(command).ok).toBe(true);
  expect(decode({ ...command, participant_id: 'invalid' }).ok).toBe(false);
  expect(decode({ ...command, participant_id: null }).ok).toBe(true);
  expect(
    decode({ ...command, custom_fields: [...command.custom_fields, ...command.custom_fields] }).ok,
  ).toBe(false);
  expect(
    decode({ command: 'get-report-analysis', person_id: id, field_id: id, option_id: option }).ok,
  ).toBe(true);
  const decoded = decode(command);
  if (!decoded.ok || decoded.message.command !== 'preview-transfer')
    throw new Error('synthetic transfer rejected');
  const message = decoded.message;
  const store = new helper.PreviewReceiptStore(id);
  const handle = store.store(
    message,
    'vlt_transfer_preview_1.a.' + 'a'.repeat(43),
    new Date(Date.now() + 60000).toISOString(),
  );
  expect(() => store.resolve(handle, { ...message, participant_id: option })).toThrow();
  expect(() => store.resolve(handle, { ...message, participant_id: null })).toThrow();
  expect(() => store.resolve(handle, { ...message, custom_fields: [] })).toThrow();
  expect(store.resolve(handle, decoded.message).receipt.toString()).toBe(
    'vlt_transfer_preview_1.a.' + 'a'.repeat(43),
  );
});

it('preserves itemized protocol bodies and binds preview handles to every item', async () => {
  const helper = await import('./valtally/scripts/helper.ts');
  const id = '10000000-0000-4000-8000-000000000001';
  const command = {
    command: 'preview-transaction',
    command_id: id,
    direction: 'expense',
    account_id: id,
    category_id: id,
    asset_id: id,
    quantity: '10',
    effective_date: '2020-01-01',
    items: [{ name: 'Synthetic item', amount: '5', quantity: '2', unit_price: '3', discount: '1' }],
  };
  const decode = (v: unknown) => helper.decodeProtocol(Buffer.from(JSON.stringify(v) + '\n'));
  const value = decode(command);
  if (!value.ok || value.message.command !== 'preview-transaction')
    throw new Error('synthetic item protocol');
  const message = value.message;
  expect(message.items).toEqual(command.items);
  const store = new helper.PreviewReceiptStore(id);
  const handle = store.store(
    message,
    'vlt_transaction_preview_1.synthetic.' + 'x'.repeat(43),
    new Date(Date.now() + 60000).toISOString(),
  );
  expect(() =>
    store.resolve(handle, { ...message, items: [{ name: 'Synthetic item', amount: '4' }] }),
  ).toThrow('receipt_binding_changed');
  expect(decode({ ...command, items: [{ name: 'Synthetic', amount: 1 }] }).ok).toBe(false);
  expect(
    decode({
      ...command,
      items: Array.from({ length: 100 }, () => ({
        name: 'Synthetic ' + 'x'.repeat(190),
        amount: '0',
      })),
    }).ok,
  ).toBe(true);
  store.cancel(handle);
});

it('accepts exact versioned rate settings and rejects malformed helper commands', async () => {
  const { decodeProtocol } = await import('./valtally/scripts/helper.js');
  const id = '30000000-0000-4000-8000-000000000001';
  const decode = (value: unknown) => decodeProtocol(Buffer.from(JSON.stringify(value) + '\n'));
  const command = {
    command: 'set-asset-rate',
    command_id: id,
    asset_id: id,
    expected_version: 1,
    source: 'manual',
    quote_asset_id: id,
    rate: '0.912345678901234567890123456789',
  };
  expect(decode(command)).toMatchObject({ ok: true, message: command });
  expect(decode({ ...command, source: 'google', rate: null })).toMatchObject({ ok: true });
  expect(decode({ ...command, source: 'unknown' })).toMatchObject({ ok: false });
  expect(decode({ ...command, rate: 1.25 })).toMatchObject({ ok: false });
  expect(decode({ ...command, rate: '1e3' })).toMatchObject({ ok: false });
  expect(decode({ ...command, expected_version: 0 })).toMatchObject({ ok: false });
});

it('decodes budget and category-parent commands without opening arbitrary API authority', async () => {
  const helper = await import('./valtally/scripts/helper.js');
  const id = '10000000-0000-4000-8000-000000000001';
  const decode = (v: unknown) => helper.decodeProtocol(Buffer.from(JSON.stringify(v) + '\n'));
  const list = { command: 'list-budgets', month: '2026-09' };
  expect(decode(list)).toMatchObject({ ok: true, message: list });
  expect(decode({ ...list, extra: true }).ok).toBe(false);
  for (const command of [
    'list-journal',
    'get-report-analysis',
    'get-period-report',
    'export-journal',
  ]) {
    const v = {
      command,
      category_id: id,
      include_subcategories: true,
      ...(command === 'get-period-report' ? { asset_id: id, group: 'categories' } : {}),
    };
    expect(decode(v).ok).toBe(true);
    expect(decode({ ...v, include_subcategories: 'true' }).ok).toBe(false);
  }
  expect(decode({ command: 'list-budgets', month: '2026-13' }).ok).toBe(false);
  const command = {
    command: 'set-budget',
    budget_id: id,
    command_id: id,
    month: '2026-09',
    category_id: id,
    asset_id: id,
    expected_version: 0,
    limit: '123.45',
    archived: false,
  };
  expect(decode(command).ok).toBe(true);
  expect(decode({ ...command, limit: 123.45 }).ok).toBe(false);
  expect(decode({ ...command, path: '/admin' }).ok).toBe(false);
  expect(
    decode({
      command: 'create-category',
      command_id: id,
      name: 'Synthetic groceries',
      direction: 'expense',
      parent_id: id,
    }).ok,
  ).toBe(true);
  expect(
    decode({
      command: 'set-category',
      command_id: id,
      resource_id: id,
      expected_version: 1,
      archived: false,
      parent_id: null,
    }).ok,
  ).toBe(true);
});

it('decodes bounded debt metadata without arbitrary API authority', async () => {
  const { decodeProtocol } = await import('./valtally/scripts/helper.js');
  const decode = (v: unknown) => decodeProtocol(Buffer.from(JSON.stringify(v) + '\n'));
  const id = '10000000-0000-4000-8000-000000000001';
  expect(decode({ command: 'list-debts' }).ok).toBe(true);
  expect(decode({ command: 'list-debts', path: '/admin' }).ok).toBe(false);
  const command = {
    command: 'set-debt',
    debt_id: id,
    command_id: id,
    expected_version: 0,
    direction: 'lent',
    counterparty: 'Synthetic person',
    due_date: null,
    note: '',
    account_id: null,
    asset_id: id,
  };
  expect(decode(command).ok).toBe(true);
  for (const change of [
    { expected_version: -1 },
    { direction: 'expense' },
    { account_id: 'foreign' },
    { counterparty: ' ' },
    { note: 'x'.repeat(2001) },
    { url: 'https://invalid.example' },
  ])
    expect(decode({ ...command, ...change }).ok).toBe(false);
});

it('decodes atomic debt funding and refuses incomplete or nonpositive amounts', async () => {
  const { decodeProtocol } = await import('./valtally/scripts/helper.js');
  const decode = (v: unknown) => decodeProtocol(Buffer.from(JSON.stringify(v) + '\n'));
  const id = '10000000-0000-4000-8000-000000000001';
  const c = {
    command: 'create-funded-debt',
    debt_id: id,
    command_id: id,
    expected_version: 0,
    direction: 'lent',
    counterparty: 'Synthetic person',
    due_date: null,
    note: '',
    account_id: null,
    asset_id: id,
    funding: { money_account_id: id, quantity: '100', effective_date: '2020-01-01' },
  };
  expect(decode(c).ok).toBe(true);
  for (const patch of [
    { expected_version: 1 },
    { account_id: id },
    { funding: undefined },
    { funding: { ...c.funding, quantity: '0' } },
    { funding: { ...c.funding, quantity: '-1' } },
    { funding: { ...c.funding, url: '/admin' } },
  ])
    expect(decode({ ...c, ...patch }).ok).toBe(false);
  expect(decode({ ...c, command: 'set-debt' }).ok).toBe(false);
});

it('decodes exact scheduled payment commands and rejects hidden authority or itemized loss', async () => {
  const { decodeProtocol } = await import('./valtally/scripts/helper.js');
  const decode = (value: unknown) => decodeProtocol(Buffer.from(JSON.stringify(value) + '\n'));
  const id = '10000000-0000-4000-8000-000000000001';
  const command = {
    command: 'set-schedule',
    schedule_id: id,
    command_id: id,
    expected_version: 0,
    mode: 'confirmation',
    archived: false,
    frequency: 'monthly',
    transaction: {
      direction: 'expense',
      account_id: id,
      category_id: id,
      effective_date: '2026-10-31',
      amount: { asset_id: id, quantity: '9007199254740993.01' },
    },
  };
  expect(decode(command).ok).toBe(true);
  const replacing = {
    ...command,
    replaces_schedule_id: '20000000-0000-4000-8000-000000000002',
    expected_replaced_version: 4,
  };
  expect(decode(replacing)).toMatchObject({ ok: true, message: replacing });
  for (const patch of [
    { expected_replaced_version: undefined },
    { replaces_schedule_id: undefined },
    { expected_replaced_version: 0 },
    { expected_replaced_version: 1.5 },
    { replaces_schedule_id: id },
    { expected_version: 1 },
  ])
    expect(decode({ ...replacing, ...patch }).ok).toBe(false);
  expect(
    decode({
      ...command,
      transaction: { ...command.transaction, amount: { asset_id: id, quantity: 12.34 } },
    }).ok,
  ).toBe(false);
  expect(decode({ ...command, transaction: { ...command.transaction, items: [] } }).ok).toBe(false);
  expect(decode({ ...command, path: '/admin' }).ok).toBe(false);
  expect(decode({ command: 'list-schedules', month: '2026-10', cursor: id }).ok).toBe(true);
  expect(decode({ command: 'list-schedules', month: '2026-10', view: 'month' }).ok).toBe(true);
  for (const view of ['typo', { toString: null }])
    expect(decode({ command: 'list-schedules', month: '2026-10', view }).ok).toBe(false);
  expect(decode({ command: 'list-schedules', month: '2026-13' }).ok).toBe(false);
  expect(decode({ command: 'list-schedules', month: '2026-10', active_only: true }).ok).toBe(true);
  expect(decode({ command: 'list-schedules', month: '2026-10', active_only: 'true' }).ok).toBe(
    false,
  );
  expect(
    decode({
      command: 'resolve-schedule',
      schedule_id: id,
      command_id: id,
      expected_version: 1,
      date: '2026-10-31',
      action: 'post',
    }).ok,
  ).toBe(true);
});

it('decodes scheduled transfers with exact amounts and rejects mixed or hidden fields', async () => {
  const { decodeProtocol } = await import('./valtally/scripts/helper.js');
  const decode = (value: unknown) => decodeProtocol(Buffer.from(JSON.stringify(value) + '\n'));
  const id = '10000000-0000-4000-8000-000000000001';
  const command = {
    command: 'set-schedule',
    schedule_id: id,
    command_id: id,
    expected_version: 0,
    mode: 'automatic',
    archived: false,
    frequency: 'monthly',
    transaction: {
      source_account_id: id,
      destination_account_id: '20000000-0000-4000-8000-000000000002',
      source_amount: { asset_id: id, quantity: '9007199254740993.01' },
      destination_amount: { asset_id: id, quantity: '9007199254740993.01' },
      effective_date: '2026-10-31',
      participant_id: null,
    },
  };
  expect(decode(command).ok).toBe(true);
  for (const patch of [
    { source_amount: { asset_id: id, quantity: 1 } },
    { destination_amount: { asset_id: id, quantity: '0' } },
    { direction: 'expense' },
    { items: [] },
    { source_amount: { ...command.transaction.source_amount, path: '/admin' } },
    { command: 'preview-transfer' },
  ])
    expect(decode({ ...command, transaction: { ...command.transaction, ...patch } }).ok).toBe(
      false,
    );
});

it('decodes category-only appearance and manual ordering without accepting it for tags or journal sorting', async () => {
  const { decodeProtocol } = await import('./valtally/scripts/helper.js');
  const decode = (v: unknown) => decodeProtocol(Buffer.from(JSON.stringify(v) + '\n'));
  const id = '10000000-0000-4000-8000-000000000001';
  const command = {
    command: 'set-category',
    command_id: id,
    resource_id: id,
    expected_version: 1,
    archived: false,
    icon: 'food',
    color: '#123abc',
    sort_order: -2,
  };
  expect(decode(command).ok).toBe(true);
  for (const invalid of [
    { command: 'set-tag' },
    { icon: 'unknown' },
    { color: 'red' },
    { sort_order: 1000001 },
    { sort_order: '2' },
  ])
    expect(decode({ ...command, ...invalid }).ok).toBe(false);
  expect(decode({ command: 'list-categories', order: 'manual' }).ok).toBe(true);
  for (const direction of ['expense', 'income'])
    expect(
      decode({ command: 'list-categories', direction, state: 'archived', search: 'Synthetic' }).ok,
    ).toBe(true);
  expect(decode({ command: 'list-categories', direction: 'transfer' }).ok).toBe(false);
  expect(decode({ command: 'list-tags', direction: 'income' }).ok).toBe(false);
  expect(decode({ command: 'list-tags', order: 'manual' }).ok).toBe(false);
  expect(decode({ command: 'list-categories', order: 'asc' }).ok).toBe(false);
  expect(decode({ command: 'list-journal', order: 'asc' }).ok).toBe(true);
});

it('decodes only bounded historical observation, policy and date-valuation commands', async () => {
  const helper = await import('./valtally/scripts/helper.js');
  const id = '10000000-0000-4000-8000-000000000001';
  const quote = '20000000-0000-4000-8000-000000000002';
  const decode = (v: unknown) => helper.decodeProtocol(Buffer.from(JSON.stringify(v) + '\n'));
  const command = {
    command: 'record-price-observation',
    command_id: id,
    observation_id: id,
    base_asset_id: id,
    quote_asset_id: quote,
    rate: '0.12345678901234567890123456789',
    observed_at: '2026-09-15T12:00:00.000Z',
    source: 'manual',
    priority: 0,
  };
  expect(decode(command)).toMatchObject({ ok: true, message: command });
  for (const rate of [1.5, '0', '-1', '1e3', `0.${'1'.repeat(31)}`])
    expect(decode({ ...command, rate }).ok).toBe(false);
  expect(
    decode({
      command: 'list-price-observations',
      base_asset_id: id,
      quote_asset_id: quote,
      limit: 100,
    }).ok,
  ).toBe(true);
  expect(
    decode({
      command: 'list-price-observations',
      base_asset_id: id,
      quote_asset_id: quote,
      limit: 101,
    }).ok,
  ).toBe(false);
  expect(decode({ ...command, quote_asset_id: id }).ok).toBe(false);
  expect(decode({ ...command, source: 'raw source text' }).ok).toBe(false);
  expect(decode({ ...command, url: 'https://example.invalid' }).ok).toBe(false);
  expect(
    decode({
      command: 'set-historical-rate-policy',
      command_id: id,
      asset_id: id,
      expected_version: 1,
      max_age_seconds: 3600,
    }).ok,
  ).toBe(true);
  const value = {
    command: 'calculate-historical-valuation',
    target_asset_id: quote,
    at: null,
    effective_date: '2026-03-29',
    timezone: 'Europe/Paris',
    positions: [{ asset_id: id, quantity: '-9007199254740993.01' }],
  };
  expect(decode(value).ok).toBe(true);
  expect(decode({ ...value, positions: [{ asset_id: id, quantity: 2 }] }).ok).toBe(false);
  expect(
    decode({ ...value, positions: Array.from({ length: 101 }, () => value.positions[0]) }).ok,
  ).toBe(false);
});

it('preserves existing choice commands beside historical rates', async () => {
  const helper = await import('./valtally/scripts/helper.js');
  for (const command of [{ command: 'list-entry-choices', kind: 'expense' }])
    expect(helper.decodeProtocol(Buffer.from(JSON.stringify(command) + '\n'))).toMatchObject({
      ok: true,
      message: command,
    });
});

it('preserves explicit fee presence in transfer/correction protocol and binds the complete receipt draft', async () => {
  const helper = await import('./valtally/scripts/helper.ts');
  const id = '10000000-0000-4000-8000-000000000001';
  const other = '20000000-0000-4000-8000-000000000002';
  const fee = { asset_id: id, quantity: '2', category_id: other, included_in_source: false };
  const command = {
    command: 'preview-transfer',
    command_id: id,
    source_account_id: id,
    destination_account_id: other,
    source_asset_id: id,
    source_quantity: '100',
    destination_asset_id: other,
    destination_quantity: '92',
    effective_date: '2020-01-01',
    fee,
  };
  const decode = (value: unknown) =>
    helper.decodeProtocol(Buffer.from(JSON.stringify(value) + '\n'));
  const decoded = decode(command);
  expect(decoded.ok).toBe(true);
  for (const invalid of [
    { ...fee, quantity: '0' },
    { ...fee, quantity: '-1' },
    { ...fee, asset_id: 'bad' },
    { ...fee, included_in_source: 'false' },
    { ...fee, unexpected: true },
  ])
    expect(decode({ ...command, fee: invalid }).ok).toBe(false);
  expect(decode({ ...command, fee: null }).ok).toBe(true);
  if (!decoded.ok || decoded.message.command !== 'preview-transfer')
    throw new Error('synthetic fee decode failed');
  const message = decoded.message;
  const store = new helper.PreviewReceiptStore(id);
  const handle = store.store(
    message,
    'vlt_transfer_preview_1.a.' + 'a'.repeat(43),
    new Date(Date.now() + 60000).toISOString(),
  );
  for (const value of [
    null,
    { ...fee, included_in_source: true },
    { ...fee, quantity: '3' },
    { ...fee, category_id: id },
  ])
    expect(() => store.resolve(handle, { ...message, fee: value })).toThrow();
  const omitted = { ...message };
  Reflect.deleteProperty(omitted, 'fee');
  expect(() => store.resolve(handle, omitted)).toThrow();
  expect(
    decode({
      command: 'preview-correction',
      command_id: id,
      correction: {
        entry_id: id,
        expected_revision_id: other,
        action: 'edit',
        transfer: {
          source_account_id: id,
          destination_account_id: other,
          source_amount: { asset_id: id, quantity: '100' },
          destination_amount: { asset_id: other, quantity: '92' },
          effective_date: '2020-01-01',
          fee,
        },
      },
    }),
  ).toMatchObject({ ok: true, message: { correction: { transfer: { fee } } } });
});

it('CLI accepts snapshot cursors only for financial lists and preserves UUID configuration cursors', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'valtally-list-cursor-'));
  workspaces.push(workspace);
  const socketPath = join(workspace, 'helper.sock');
  const received: unknown[] = [];
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    let text = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      text += chunk;
    });
    socket.once('end', () => {
      received.push(JSON.parse(text));
      socket.end('{"ok":true,"data":{}}\n');
    });
  });
  try {
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    await chmod(socketPath, 0o600);
    const uuid = '00000000-0000-4000-8000-000000000001';
    for (const command of ['list-transactions', 'list-transfers', 'list-accounts']) {
      const cursor = command === 'list-accounts' ? uuid : '3:2';
      const result = await run(process.execPath, [
        join(PACKAGE_DIRECTORY, 'scripts/helper.ts'),
        command,
        '--socket',
        socketPath,
        '--cursor',
        cursor,
      ]);
      expect(result.code).toBe(0);
      expect(received.at(-1)).toMatchObject({ command, cursor });
      const invalid = await run(process.execPath, [
        join(PACKAGE_DIRECTORY, 'scripts/helper.ts'),
        command,
        '--socket',
        socketPath,
        '--cursor',
        command === 'list-accounts' ? '3:2' : uuid,
      ]);
      expect(invalid.code).toBe(1);
      expect(invalid.stdout).toContain('invalid_cursor');
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it('requires exact debt deletion identity and fresh debt/ledger versions', async () => {
  const { decodeProtocol } = await import('./valtally/scripts/helper.js');
  const decode = (v: unknown) => decodeProtocol(Buffer.from(JSON.stringify(v) + '\n'));
  const id = '10000000-0000-4000-8000-000000000001';
  const command = {
    command: 'delete-debt',
    debt_id: id,
    command_id: id,
    expected_version: 1,
    expected_ledger_version: '42',
  };
  expect(decode(command).ok).toBe(true);
  for (const change of [
    { expected_version: 0 },
    { expected_version: 1.5 },
    { expected_ledger_version: 42 },
    { expected_ledger_version: '01' },
    { expected_ledger_version: '-1' },
    { debt_id: 'invalid' },
    { url: '/admin' },
  ])
    expect(decode({ ...command, ...change }).ok).toBe(false);
  const incomplete: Partial<typeof command> = { ...command };
  delete incomplete.expected_ledger_version;
  expect(decode(incomplete).ok).toBe(false);
});

it('accepts exact budget journal scopes in helper list and export without mixing selector modes', async () => {
  const { decodeProtocol } = await import('./valtally/scripts/protocol.js');
  const decode = (value: unknown) => decodeProtocol(Buffer.from(JSON.stringify(value) + '\n'));
  const id = '00000000-0000-4000-8000-000000000001';
  for (const command of ['list-journal', 'export-journal']) {
    expect(decode({ command, budget_id: id }).ok).toBe(true);
    expect(decode({ command, budget_category_id: id, budget_year: '2026' }).ok).toBe(true);
    expect(decode({ command, budget_category_id: id }).ok).toBe(false);
    expect(decode({ command, budget_year: '0000', budget_category_id: id }).ok).toBe(false);
    expect(decode({ command, budget_id: id, budget_category_id: id, budget_year: '2026' }).ok).toBe(
      false,
    );
  }
});

it('accepts journal column filters and expanded category icons without broadening tag metadata', async () => {
  const { decodeProtocol } = await import('./valtally/scripts/helper.js');
  const decode = (value: unknown) => decodeProtocol(Buffer.from(JSON.stringify(value) + '\n'));
  const id = '10000000-0000-4000-8000-000000000001';
  for (const command of ['list-journal', 'export-journal']) {
    expect(
      decode({
        command,
        merchant: 'Synthetic 10%',
        comment: 'Synthetic note',
        participant_id: id,
        asset_id: id,
        amount_min: '0',
        amount_max: '9007199254740993.01',
      }).ok,
    ).toBe(true);
    for (const invalid of [
      { amount_min: '1' },
      { asset_id: id, amount_max: '-1' },
      { asset_id: id, amount_min: 1 },
      { merchant: 'x'.repeat(201) },
      { participant_id: 'other' },
    ])
      expect(decode({ command, ...invalid }).ok).toBe(false);
  }
  for (const icon of ['gift', 'groceries', 'travel', 'family', 'business']) {
    const fields = { command_id: id, resource_id: id, expected_version: 1, archived: false, icon };
    expect(decode({ command: 'set-category', ...fields }).ok).toBe(true);
    expect(decode({ command: 'set-tag', ...fields }).ok).toBe(false);
  }
});

it('accepts bounded report selections and paired comparison dates in the installed helper', async () => {
  const { decodeProtocol } = await import('./valtally/scripts/protocol.js');
  const decode = (value: unknown) => decodeProtocol(Buffer.from(JSON.stringify(value) + '\n'));
  const id = '10000000-0000-4000-8000-000000000001';
  const fields = {
    account_ids: id,
    exclude_account_ids: id,
    category_ids: id,
    exclude_category_ids: id,
    tag_ids: id,
    exclude_tag_ids: id,
  };
  expect(
    decode({
      command: 'get-report-analysis',
      ...fields,
      compare_from: '2024-02-01',
      compare_to: '2024-02-29',
    }).ok,
  ).toBe(true);
  expect(
    decode({ command: 'list-journal', ...fields, report_flows: true, include_transfer_fees: true })
      .ok,
  ).toBe(true);
  for (const field of Object.keys(fields)) {
    expect(
      decode({ command: 'get-report-analysis', [field]: Array(50).fill(id).join(',') }).ok,
    ).toBe(true);
    expect(
      decode({ command: 'get-report-analysis', [field]: Array(51).fill(id).join(',') }).ok,
    ).toBe(false);
    expect(decode({ command: 'list-journal', [field]: `${id},not-a-uuid` }).ok).toBe(false);
  }
  for (const dates of [
    { compare_from: '2024-01-01' },
    { compare_from: '2024-03-01', compare_to: '2024-02-29' },
    { compare_from: '2023-02-29', compare_to: '2023-03-01' },
  ])
    expect(decode({ command: 'get-report-analysis', ...dates }).ok).toBe(false);
  expect(decode({ command: 'list-journal', report_flows: 'true' }).ok).toBe(false);
});

it('requires the configured API destination for a helper POST', async () => {
  const { executeApiCommand } = await import('./valtally/scripts/http.ts');
  const { SourceAnalysis } = await import('./valtally/scripts/easyfinance.ts');
  const { PreviewReceiptStore } = await import('./valtally/scripts/receipts.ts');
  const request = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({}));
  try {
    await executeApiCommand(
      {
        baseUrl: new URL('https://api.synthetic.invalid'),
        spaceId: 'synthetic-space',
        sources: [],
        socketPath: 'unused',
        tokenFd: 0,
      },
      { buffer: Buffer.from('synthetic'), length: 9 },
      new PreviewReceiptStore('synthetic-space'),
      new SourceAnalysis([]),
      {
        command: 'create-category',
        command_id: 'synthetic-command',
        name: 'Synthetic',
        direction: 'expense',
      },
    );
    expect(request).toHaveBeenCalledWith(
      'https://api.synthetic.invalid/api/v1/spaces/synthetic-space/categories',
      expect.objectContaining({ method: 'POST', redirect: 'error' }),
    );
  } finally {
    request.mockRestore();
  }
});
