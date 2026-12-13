#!/usr/bin/env node
// Explicit local PostgreSQL diagnostic, separate from smoke qualification.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { clearTimeout, setTimeout } from 'node:timers';

if (!process.version.startsWith('v24.'))
  throw new Error('Read-cost diagnostic requires Node.js 24');
const cwd = fileURLToPath(new URL('../', import.meta.url));
const image = readFileSync(new URL('../compose.yaml', import.meta.url), 'utf8').match(
  /image: (postgres:17-alpine@sha256:[a-f0-9]{64})/,
)?.[1];
if (!image) throw new Error('Pinned PostgreSQL 17 image is missing');
const owner = randomUUID();
const name = 'valtally-read-cost-' + owner;
const password = randomBytes(24).toString('hex');
const env = { ...process.env, POSTGRES_PASSWORD: password };
let child;
let stopping = false;
const docker = (args) => spawnSync('docker', args, { cwd, env, encoding: 'utf8', timeout: 30_000 });
function stop(signal = 'SIGTERM') {
  stopping = true;
  if (child?.pid) {
    try {
      process.kill(-child.pid, signal);
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  }
}
const deadline = setTimeout(() => stop('SIGKILL'), 120_000);
const interrupt = () => stop();
process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);
try {
  if (docker(['inspect', name]).status === 0)
    throw new Error('Disposable container name already exists');
  const started = docker([
    'run',
    '--detach',
    '--name',
    name,
    '--label',
    'valtally.read-cost.owner=' + owner,
    '--publish',
    '127.0.0.1::5432',
    '--env',
    'POSTGRES_PASSWORD',
    '--env',
    'POSTGRES_DB=valtally',
    image,
  ]);
  if (started.status !== 0) throw new Error('Cannot start disposable PostgreSQL 17');
  const published = docker(['port', name, '5432/tcp']);
  const port = published.stdout.trim().match(/^127\.0\.0\.1:(\d+)$/)?.[1];
  if (!port) throw new Error('Cannot resolve private PostgreSQL port');
  let ready = false;
  for (let attempt = 0; attempt < 100 && !stopping; attempt++) {
    if (docker(['exec', name, 'pg_isready', '-U', 'postgres', '-d', 'valtally']).status === 0) {
      ready = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!ready) throw new Error('Disposable PostgreSQL did not become ready');
  const status = await new Promise((resolve, reject) => {
    child = spawn(
      process.execPath,
      [
        'node_modules/vitest/vitest.mjs',
        'run',
        '--project',
        'integration',
        'apps/server/test/integration/read-cost.test.ts',
        'apps/server/test/integration/runtime-pool.test.ts',
        'apps/server/test/integration/space-tenancy.test.ts',
        'apps/server/test/integration/transactions-ledger.test.ts',
        'apps/server/test/integration/transfers-ledger.test.ts',
        '--testNamePattern',
        [
          'read-work budget',
          'connection ceiling',
          'bounded number of parameterized SQL plans',
          'pooled generic SQL plan',
          'preserves filtered summary and report',
          'retains zero summary rows',
          'journal counts same-asset and FX transfers',
          'corrects stable entries across financial shapes',
          'reconciles per-unit reports and selected export',
          'pages complete category and monthly reports',
          'keeps itemized revision history and exact category reports',
          'Overview root totals reconcile',
          'filters journal columns before paging',
          'keeps report include/exclude allocations',
          'posts one exact same-asset=',
        ].join('|'),
      ],
      {
        cwd,
        detached: true,
        stdio: 'inherit',
        env: {
          ...process.env,
          VALTALLY_TEST_POSTGRES_URL: `postgresql://postgres:${password}@127.0.0.1:${port}/valtally`,
          VALTALLY_TEST_MIGRATION_DB_PASSWORD: randomBytes(24).toString('hex'),
          VALTALLY_TEST_RUNTIME_DB_PASSWORD: randomBytes(24).toString('hex'),
          VALTALLY_TEST_DISPATCHER_DB_PASSWORD: randomBytes(24).toString('hex'),
        },
      },
    );
    child.once('error', reject);
    child.once('exit', (code) => resolve(code ?? 1));
  });
  process.exitCode = stopping ? 124 : status;
} catch (error) {
  // Child tests never log credentials or rows; infrastructure errors stay generic.
  console.error(error instanceof Error ? error.message : 'Read-cost diagnostic failed');
  process.exitCode = 1;
} finally {
  clearTimeout(deadline);
  process.off('SIGINT', interrupt);
  process.off('SIGTERM', interrupt);
  stop('SIGKILL');
  const owned = docker([
    'inspect',
    '--format',
    '{{index .Config.Labels "valtally.read-cost.owner"}}',
    name,
  ]);
  if (owned.status === 0 && owned.stdout.trim() === owner) {
    if (docker(['rm', '--force', '--volumes', name]).status !== 0) process.exitCode = 1;
  }
}
