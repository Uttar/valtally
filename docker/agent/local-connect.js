import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { createConnection } from 'node:net';
import { open, unlink } from 'node:fs/promises';
import { setTimeout, clearTimeout } from 'node:timers';
import { setTimeout as delay } from 'node:timers/promises';
import { connectionArguments } from './connect.js';

const socket = '/run/valtally-agent/helper.sock';
const lock = '/run/valtally-agent/connect.lock';
const result = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);

function liveSocket() {
  return new Promise((resolve) => {
    const probe = createConnection(socket);
    const finish = (live) => {
      probe.destroy();
      resolve(live);
    };
    probe.setTimeout(500, () => finish(false));
    probe.once('connect', () => finish(true));
    probe.once('error', () => finish(false));
  });
}

async function receive() {
  if (process.stdin.isTTY) throw new Error('private_pipe_required');
  const timeout = setTimeout(() => process.stdin.destroy(new Error('grant_timeout')), 15_000);
  const chunks = [];
  let length = 0;
  try {
    for await (const chunk of process.stdin) {
      chunks.push(chunk);
      length += chunk.length;
      if (length > 2048) throw new Error('invalid_local_grant');
    }
    const bytes = Buffer.concat(chunks);
    try {
      const grant = JSON.parse(bytes.toString());
      if (
        grant.version !== 1 ||
        typeof grant.space_id !== 'string' ||
        typeof grant.credential !== 'string' ||
        grant.credential.length > 512 ||
        !grant.credential.startsWith(`vlt_pat_1.${grant.space_id}.`)
      )
        throw new Error('invalid_local_grant');
      return grant;
    } finally {
      bytes.fill(0);
    }
  } finally {
    clearTimeout(timeout);
    for (const chunk of chunks) chunk.fill(0);
  }
}

async function main() {
  let locked;
  let child;
  let ready = false;
  let token;
  try {
    locked = await open(lock, 'wx', 0o600);
    if (await liveSocket()) throw new Error('helper_already_connected');
    const grant = await receive();
    const args = connectionArguments(['--space-id', grant.space_id, ...process.argv.slice(2)]);
    token = Buffer.from(grant.credential);
    grant.credential = '';
    child = spawn(process.execPath, ['/opt/valtally/scripts/helper.ts', ...args], {
      detached: true,
      stdio: ['ignore', 'ignore', 'ignore', 'pipe'],
    });
    let failed = false;
    child.once('error', () => {
      failed = true;
    });
    child.stdio[3].on('error', () => {
      failed = true;
      token.fill(0);
    });
    child.stdio[3].end(token, () => token.fill(0));
    for (let attempt = 0; attempt < 100; attempt++) {
      if (failed || child.exitCode !== null || child.signalCode !== null) break;
      if (await liveSocket()) {
        ready = true;
        break;
      }
      await delay(100);
    }
    if (!ready) throw new Error('local_helper_start_failed');
    child.unref();
    result({ ok: true, state: 'serving', space_id: grant.space_id });
  } finally {
    token?.fill(0);
    if (!ready) child?.kill('SIGTERM');
    if (locked) {
      await locked.close();
      await unlink(lock);
    }
  }
}

if (process.argv[2] === '--probe' && process.argv.length === 3) {
  process.exitCode = (await liveSocket()) ? 0 : 1;
} else
  await main().catch(() => {
    // Never echo the grant, source input, parser exception or child output.
    result({ ok: false, code: 'local_connection_failed' });
    process.exitCode = 1;
  });
