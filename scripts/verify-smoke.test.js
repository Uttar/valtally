import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import test from 'node:test';

const source = new URL('../', import.meta.url);

function fixture(t, mode = 'pass') {
  const root = mkdtempSync(join(tmpdir(), 'valtally-smoke-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['scripts', 'bin', 'node_modules/typescript/bin', 'node_modules/vitest']) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  for (const file of [
    'verify.sh',
    'verify-harness-lib.sh',
    'verify-smoke.sh',
    'verify-github-ci.sh',
    'verify-smoke.js',
    'verify-selection.test.sh',
  ]) {
    copyFileSync(new URL(`scripts/${file}`, source), join(root, 'scripts', file));
  }
  for (const file of ['node_modules/typescript/bin/tsc', 'node_modules/vitest/vitest.mjs']) {
    writeFileSync(join(root, file), '');
  }
  const script = (name, body) =>
    writeFileSync(join(root, 'bin', name), `#!/bin/bash\nset -eu\n${body}\n`, { mode: 0o700 });
  script('docker', 'echo unexpected-docker >> "$SMOKE_FIXTURE/calls"; exit 81');
  script('pnpm', 'echo unexpected-install >> "$SMOKE_FIXTURE/calls"; exit 82');
  script(
    'node',
    `
if [[ "$1" == */verify-smoke.js ]]; then exec "$SMOKE_REAL_NODE" "$@"; fi
if [[ "$1" == --version ]]; then
  if [[ "$SMOKE_MODE" == old-node ]]; then echo v22.0.0; else echo v24.19.0; fi
  exit 0
fi
printf '%s\\n' "$*" >> "$SMOKE_FIXTURE/calls"
if [[ "$SMOKE_MODE" == fail && "$1" == node_modules/typescript/bin/tsc ]]; then exit 42; fi
if [[ "$SMOKE_MODE" == fail-ci && "$1" == node_modules/vitest/vitest.mjs ]]; then exit 43; fi
if [[ "$SMOKE_MODE" == hang ]]; then
  trap '' TERM
  (sleep 0.7; touch "$SMOKE_FIXTURE/leaked") &
  wait
fi
`,
  );
  const run = (...args) =>
    spawnSync('bash', ['scripts/verify.sh', ...args], {
      cwd: root,
      env: {
        ...process.env,
        PATH: `${root}/bin:${process.env.PATH}`,
        SMOKE_REAL_NODE: process.execPath,
        SMOKE_FIXTURE: root,
        SMOKE_MODE: mode,
      },
      encoding: 'utf8',
      timeout: 5_000,
    });
  const calls = () =>
    existsSync(join(root, 'calls')) ? readFileSync(join(root, 'calls'), 'utf8') : '';
  const hang = (scope = 'smoke') =>
    spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
    import { runSmoke, SMOKE_TIMEOUT_MS, GITHUB_CI_TIMEOUT_MS } from ${JSON.stringify(new URL('scripts/verify-smoke.js', source).href)};
    if (SMOKE_TIMEOUT_MS !== 120000) process.exit(99);
    if (GITHUB_CI_TIMEOUT_MS !== 30000) process.exit(98);
    process.exitCode = await runSmoke({ cwd: ${JSON.stringify(root)}, scope: ${JSON.stringify(scope)}, timeoutMs: 300, graceMs: 100 });
  `,
      ],
      {
        env: {
          ...process.env,
          PATH: `${root}/bin:${process.env.PATH}`,
          SMOKE_FIXTURE: root,
          SMOKE_MODE: 'hang',
        },
        encoding: 'utf8',
        timeout: 5_000,
      },
    );
  return { root, run, calls, hang };
}

test('default smoke succeeds without Docker, installs, builds or the extended suite', (t) => {
  const f = fixture(t);
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /smoke: PASS/);
  assert.match(f.calls(), /vitest.mjs run --project smoke/);
  assert.equal(f.calls().match(/typescript\/bin\/tsc/g)?.length, 4);
  assert.match(f.calls(), /tsc --noEmit -p apps\/agent\/tsconfig.json/);
  assert.doesNotMatch(f.calls(), /unexpected|--project unit|build/);
});

test('explicit github-ci runs its small profile without local typechecks or smoke', (t) => {
  const f = fixture(t);
  const result = f.run('github-ci');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /github-ci: PASS/);
  assert.match(f.calls(), /vitest.mjs run --project github-ci/);
  assert.doesNotMatch(f.calls(), /typescript|--project smoke|--project unit|unexpected|build/);
});

test('a failed github-ci test keeps its exit and never reports success', (t) => {
  const f = fixture(t, 'fail-ci');
  const result = f.run('github-ci');
  assert.equal(result.status, 43, result.stderr);
  assert.doesNotMatch(result.stdout, /github-ci: PASS/);
});

test('a failed smoke stage keeps its failure and stops later stages', (t) => {
  const f = fixture(t, 'fail');
  const result = f.run('smoke');
  assert.equal(result.status, 42, result.stderr);
  assert.doesNotMatch(result.stdout, /smoke: PASS/);
  assert.doesNotMatch(f.calls(), /vitest/);
});

test('missing dependencies fail promptly without trying to install', (t) => {
  const f = fixture(t);
  rmSync(join(f.root, 'node_modules/vitest/vitest.mjs'));
  const result = f.run();
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /dependencies missing/);
  assert.equal(f.calls(), '');
});

test('unsupported Node fails before checks', (t) => {
  const f = fixture(t, 'old-node');
  const result = f.run();
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /requires Node.js 24/);
  assert.equal(f.calls(), '');
});

test('deadline kills stubborn workers and their descendants without a false pass', async (t) => {
  const f = fixture(t, 'hang');
  const result = f.hang();
  assert.equal(result.error, undefined);
  assert.equal(result.status, 124, result.stderr);
  assert.doesNotMatch(result.stdout, /smoke: PASS/);
  await setTimeout(800);
  assert.equal(existsSync(join(f.root, 'leaked')), false, 'a descendant survived the deadline');
});

test('github-ci deadline kills its process group without a false pass', async (t) => {
  const f = fixture(t, 'hang');
  const result = f.hang('github-ci');
  assert.equal(result.error, undefined);
  assert.equal(result.status, 124, result.stderr);
  assert.doesNotMatch(result.stdout, /github-ci: PASS/);
  await setTimeout(800);
  assert.equal(existsSync(join(f.root, 'leaked')), false, 'a descendant survived the deadline');
});
